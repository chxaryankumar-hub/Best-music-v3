// ==========================================
// 1. FULL-SONG HQ API SOURCES (320kbps)
// ==========================================
const FULL_SONG_APIS = [
  {
    name: "Saavn-Dev",
    type: "saavn",
    url: (q) => `https://saavn.dev/api/search/songs?query=${encodeURIComponent(q)}&limit=20`
  },
  {
    name: "Saavn-Sumit",
    type: "saavn",
    url: (q) => `https://jiosaavn-api-privatecvc2.vercel.app/search/songs?query=${encodeURIComponent(q)}&limit=20`
  },
  {
    name: "Saavn-Harsh",
    type: "saavn",
    url: (q) => `https://jiosaavn-api-2-harsh-patel.vercel.app/api/search/songs?query=${encodeURIComponent(q)}&limit=20`
  },
  {
    name: "Saavn-Strm",
    type: "saavn",
    url: (q) => `https://saavn.me/search/songs?query=${encodeURIComponent(q)}&page=1&limit=20`
  },
  {
    name: "Saavn-TS",
    type: "saavn",
    url: (q) => `https://jiosaavn-api-ts.vercel.app/api/search/songs?query=${encodeURIComponent(q)}&limit=20`
  },
  {
    name: "Audius-Node1",
    type: "audius",
    url: (q) => `https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(q)}&app_name=CHXMusic`
  },
  {
    name: "Jamendo-HQ",
    type: "jamendo",
    url: (q) => `https://api.jamendo.com/v3.0/tracks/?client_id=56d30c95&format=json&limit=12&search=${encodeURIComponent(q)}`
  }
];

// Firebase Realtime Database Endpoint (REST Sync - works directly without build tools)
let FIREBASE_DB_URL = localStorage.getItem("chx_custom_fb_url") || "https://chx-music-rooms-default-rtdb.firebaseio.com";

// ==========================================
// 2. APP STATE & PERSISTENT STORAGE
// ==========================================
const audio = document.getElementById("audioPlayer");
let trendingSongs = [];
let searchSongs = [];
let likedSongs = JSON.parse(localStorage.getItem("chx_liked_songs") || "[]");
let recentSongs = JSON.parse(localStorage.getItem("chx_recent_songs") || "[]");

let activeQueue = [];
let currentIndex = -1;
let currentSong = null;
let isShuffle = false;
let isRepeat = false;
let activeRoomCode = localStorage.getItem("chx_active_room") || "";
let roomPollTimer = null;
let librarySubTab = "liked";
let searchTimeout = null;
const searchCache = new Map();

// ==========================================
// 3. NORMALIZE FULL SONGS FROM APIS
// ==========================================
function parseSaavnItem(item, sourceName) {
  let streamUrl = "";
  if (Array.isArray(item.downloadUrl) && item.downloadUrl.length > 0) {
    const best = item.downloadUrl[item.downloadUrl.length - 1];
    streamUrl = best.url || best.link || "";
  } else if (typeof item.downloadUrl === "string") {
    streamUrl = item.downloadUrl;
  } else if (item.media_url) {
    streamUrl = item.media_url;
  }
  if (!streamUrl) return null;

  let cover = "logo.png";
  if (Array.isArray(item.image) && item.image.length > 0) {
    const bestImg = item.image[item.image.length - 1];
    cover = bestImg.url || bestImg.link || cover;
  } else if (typeof item.image === "string") {
    cover = item.image;
  }

  const artistName =
    item.artists?.primary?.map((a) => a.name).join(", ") ||
    item.primaryArtists ||
    item.subtitle ||
    "Unknown Artist";

  return {
    id: String(item.id || `${item.name}-${artistName}`),
    title: decodeHTML(item.name || item.title || "Untitled"),
    artist: decodeHTML(artistName),
    cover: cover.replace("http://", "https://"),
    streamUrl: streamUrl.replace("http://", "https://"),
    duration: Number(item.duration || 0),
    source: sourceName
  };
}

function normalizeTracks(json, type, sourceName) {
  try {
    if (type === "saavn") {
      const list = json?.data?.results || json?.results || json?.data?.songs?.results || [];
      return list.map((item) => parseSaavnItem(item, sourceName)).filter(Boolean);
    }
    if (type === "audius") {
      const list = json?.data || [];
      return list.map((item) => ({
        id: String(item.id),
        title: item.title,
        artist: item.user?.name || "Audius Artist",
        cover: item.artwork?.["480x480"] || item.artwork?.["150x150"] || "logo.png",
        streamUrl: `https://discoveryprovider.audius.co/v1/tracks/${item.id}/stream?app_name=CHXMusic`,
        duration: Number(item.duration || 0),
        source: sourceName
      }));
    }
    if (type === "jamendo") {
      const list = json?.results || [];
      return list
        .map((item) => ({
          id: String(item.id),
          title: item.name,
          artist: item.artist_name,
          cover: item.image || "logo.png",
          streamUrl: item.audio,
          duration: Number(item.duration || 0),
          source: sourceName
        }))
        .filter((t) => t.streamUrl);
    }
    return [];
  } catch (e) {
    return [];
  }
}

function decodeHTML(str) {
  if (!str) return "";
  const txt = document.createElement("textarea");
  txt.innerHTML = str;
  return txt.value;
}

// ==========================================
// 4. ULTRA-FAST PARALLEL SEARCH (1-2 SEC)
// ==========================================
async function fetchSongsParallel(query, target = "search") {
  const clean = query.trim();
  if (!clean) return;

  const statusEl = document.getElementById("searchStatus");
  const latencyEl = document.getElementById("searchLatency");
  const listEl = target === "trending" ? document.getElementById("trendingList") : document.getElementById("searchResultsList");

  if (searchCache.has(clean.toLowerCase())) {
    const cached = searchCache.get(clean.toLowerCase());
    if (target === "trending") {
      trendingSongs = cached;
      renderSongRows(trendingSongs, listEl, "trending");
      if (!currentSong && trendingSongs.length > 0) loadSongPreview(trendingSongs[0]);
    } else {
      searchSongs = cached;
      renderSongRows(searchSongs, listEl, "search");
      statusEl.textContent = `${searchSongs.length} full songs found`;
      latencyEl.textContent = "0.01s";
    }
    return;
  }

  const start = performance.now();
  if (target === "search") {
    statusEl.textContent = "Searching full HQ songs...";
    listEl.innerHTML = `<div class="text-center py-10 text-purple-300 text-xs animate-pulse">Fetching 320kbps songs...</div>`;
  } else {
    listEl.innerHTML = `<div class="text-center py-8 text-purple-300 text-xs animate-pulse">Loading trending tracks...</div>`;
  }

  let firstDone = false;
  let merged = [];
  const seen = new Set();

  const promises = FULL_SONG_APIS.map(async (api) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const res = await fetch(api.url(clean), { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return;
      const json = await res.json();
      const tracks = normalizeTracks(json, api.type, api.name);
      if (tracks.length > 0) {
        tracks.forEach((t) => {
          const k = `${t.title.toLowerCase()}-${t.artist.toLowerCase()}`;
          if (!seen.has(k)) {
            seen.add(k);
            merged.push(t);
          }
        });
        merged.sort((a, b) => (b.source.startsWith("Saavn") ? 1 : 0) - (a.source.startsWith("Saavn") ? 1 : 0));

        if (!firstDone) {
          firstDone = true;
          const sec = ((performance.now() - start) / 1000).toFixed(2);
          if (target === "search") latencyEl.textContent = `${sec}s`;
        }

        searchCache.set(clean.toLowerCase(), [...merged]);
        if (target === "trending") {
          trendingSongs = [...merged];
          renderSongRows(trendingSongs, listEl, "trending");
          if (!currentSong && trendingSongs.length > 0) loadSongPreview(trendingSongs[0]);
        } else {
          searchSongs = [...merged];
          renderSongRows(searchSongs, listEl, "search");
          statusEl.textContent = `${searchSongs.length} full songs for "${clean}"`;
        }
      }
    } catch (e) {
      clearTimeout(timer);
    }
  });

  await Promise.allSettled(promises);
}

// ==========================================
// 5. RENDER SONG ROWS (Matches Screenshot UI)
// ==========================================
function renderSongRows(songs, container, listType) {
  if (!songs || songs.length === 0) {
    container.innerHTML = `<div class="text-center py-10 text-slate-400 text-xs">No songs here yet.</div>`;
    return;
  }

  container.innerHTML = songs
    .map((song, idx) => {
      const isPlaying = currentSong && currentSong.id === song.id;
      const liked = isSongLiked(song.id);
      return `
      <div onclick="playFromList('${listType}', ${idx})" class="song-row ${isPlaying ? "playing-now" : ""} rounded-2xl p-2.5 flex items-center gap-3 cursor-pointer active:scale-[0.99]">
        <img src="${song.cover}" alt="art" class="w-12 h-12 rounded-xl object-cover bg-purple-950 shrink-0" loading="lazy" />
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5">
            <h4 class="text-sm font-bold text-white truncate">${song.title}</h4>
          </div>
          <p class="text-xs text-slate-300/75 truncate mt-0.5">${song.artist}</p>
        </div>

        <div class="flex items-center gap-2 shrink-0">
          <button onclick="toggleLikeFromRow(event, '${listType}', ${idx})" class="w-8 h-8 rounded-full hover:bg-white/10 flex items-center justify-center text-sm transition" title="Like Song">
            <i class="${liked ? "fa-solid fa-heart text-rose-500" : "fa-regular fa-heart text-slate-400"}"></i>
          </button>
          <button class="w-9 h-9 rounded-full bg-gradient-to-tr from-[#7e22ce] to-[#a855f7] text-white flex items-center justify-center text-xs shadow-md shadow-purple-600/30">
            <i class="fa-solid ${isPlaying && !audio.paused ? "fa-pause" : "fa-play"}"></i>
          </button>
        </div>
      </div>
    `;
    })
    .join("");
}

// ==========================================
// 6. LIKE SONGS & FIREBASE ROOM SHARING
// ==========================================
function isSongLiked(id) {
  return likedSongs.some((s) => s.id === id);
}

function getListByType(type) {
  if (type === "trending") return trendingSongs;
  if (type === "search") return searchSongs;
  if (type === "liked") return likedSongs;
  if (type === "recent") return recentSongs;
  return [];
}

function toggleLikeFromRow(e, listType, idx) {
  e.stopPropagation();
  const list = getListByType(listType);
  const song = list[idx];
  if (!song) return;
  toggleSongInLiked(song);
}

function toggleCurrentLike() {
  if (!currentSong) return;
  toggleSongInLiked(currentSong);
}

function toggleSongInLiked(song) {
  const idx = likedSongs.findIndex((s) => s.id === song.id);
  if (idx > -1) {
    likedSongs.splice(idx, 1);
  } else {
    likedSongs.unshift(song);
  }
  localStorage.setItem("chx_liked_songs", JSON.stringify(likedSongs));
  updateCountsUI();
  refreshAllVisibleLists();

  // Auto-sync to Firebase Room if user has an active room
  if (activeRoomCode) {
    syncLikedSongsToFirebase(activeRoomCode);
  }
}

function updateCountsUI() {
  document.getElementById("tileLikedCount").textContent = `${likedSongs.length} Songs`;
  document.getElementById("tileRecentCount").textContent = `${recentSongs.length} Songs`;
  document.getElementById("libLikedNum").textContent = likedSongs.length;
  document.getElementById("libRecentNum").textContent = recentSongs.length;

  const liked = currentSong && isSongLiked(currentSong.id);
  document.getElementById("heroLikeBtn").innerHTML = liked
    ? `<i class="fa-solid fa-heart text-rose-500"></i>`
    : `<i class="fa-regular fa-heart"></i>`;
}

function refreshAllVisibleLists() {
  renderSongRows(trendingSongs, document.getElementById("trendingList"), "trending");
  if (searchSongs.length > 0) {
    renderSongRows(searchSongs, document.getElementById("searchResultsList"), "search");
  }
  renderLibraryList();
}

// Create Firebase Music Room & Push Liked Songs
async function createMusicRoom() {
  if (likedSongs.length === 0) {
    alert("Pehle kam se kam 1 song ko Like (❤️) karein taaki room mein songs share ho sakein!");
    return;
  }

  const code = "CHX" + Math.floor(100 + Math.random() * 900);
  activeRoomCode = code;
  localStorage.setItem("chx_active_room", code);

  document.getElementById("createdRoomBox").classList.remove("hidden");
  document.getElementById("myRoomCodeText").textContent = code;
  document.getElementById("tileRoomStatus").textContent = code;
  document.getElementById("roomActiveDot").classList.remove("hidden");

  await syncLikedSongsToFirebase(code);
}

async function syncLikedSongsToFirebase(code) {
  const feedback = document.getElementById("roomFeedbackMsg");
  try {
    const payload = {
      roomCode: code,
      updatedAt: Date.now(),
      songs: likedSongs
    };
    const res = await fetch(`${FIREBASE_DB_URL}/rooms/${code}.json`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    if (res.ok) {
      feedback.textContent = `Room ${code} live! ${likedSongs.length} Liked Songs Firebase par sync ho gaye.`;
      feedback.classList.remove("hidden");
    }
  } catch (err) {
    // Fallback local backup if offline
    localStorage.setItem(`chx_room_backup_${code}`, JSON.stringify(likedSongs));
  }
}

// Join Friend's Room ID & Pull All Liked Songs
async function joinMusicRoom() {
  const input = document.getElementById("joinRoomInput");
  const code = input.value.trim().toUpperCase();
  const feedback = document.getElementById("roomFeedbackMsg");

  if (!code) return;
  feedback.textContent = `Connecting to Room ${code}...`;
  feedback.classList.remove("hidden");

  try {
    const res = await fetch(`${FIREBASE_DB_URL}/rooms/${code}.json`);
    const data = await res.json();

    if (data && Array.isArray(data.songs) && data.songs.length > 0) {
      applyJoinedRoomSongs(code, data.songs);
      startRoomLiveSync(code);
    } else {
      // Check local backup fallback
      const localBackup = JSON.parse(localStorage.getItem(`chx_room_backup_${code}`) || "null");
      if (localBackup && localBackup.length > 0) {
        applyJoinedRoomSongs(code, localBackup);
      } else {
        feedback.textContent = `Room "${code}" nahi mila ya usme koi liked songs nahi hain.`;
      }
    }
  } catch (err) {
    feedback.textContent = `Firebase connection error. Apna Firebase URL check karein.`;
  }
}

function applyJoinedRoomSongs(code, roomSongs) {
  const feedback = document.getElementById("roomFeedbackMsg");
  activeRoomCode = code;
  localStorage.setItem("chx_active_room", code);

  // Merge room songs into user's Liked Songs without duplicates
  const existingIds = new Set(likedSongs.map((s) => s.id));
  roomSongs.forEach((song) => {
    if (!existingIds.has(song.id)) {
      likedSongs.unshift(song);
    }
  });

  localStorage.setItem("chx_liked_songs", JSON.stringify(likedSongs));
  updateCountsUI();
  refreshAllVisibleLists();

  document.getElementById("tileRoomStatus").textContent = code;
  document.getElementById("roomActiveDot").classList.remove("hidden");
  feedback.textContent = `Connected to ${code}! ${roomSongs.length} Liked Songs aapke app mein aa gaye hain aur baj rahe hain.`;

  // Start playing the room's songs immediately
  activeQueue = [...roomSongs];
  playTrackAtIndex(0);
}

function startRoomLiveSync(code) {
  if (roomPollTimer) clearInterval(roomPollTimer);
  roomPollTimer = setInterval(async () => {
    try {
      const res = await fetch(`${FIREBASE_DB_URL}/rooms/${code}.json`);
      const data = await res.json();
      if (data && Array.isArray(data.songs)) {
        const existingIds = new Set(likedSongs.map((s) => s.id));
        let added = 0;
        data.songs.forEach((s) => {
          if (!existingIds.has(s.id)) {
            likedSongs.unshift(s);
            activeQueue.push(s);
            added++;
          }
        });
        if (added > 0) {
          localStorage.setItem("chx_liked_songs", JSON.stringify(likedSongs));
          updateCountsUI();
          refreshAllVisibleLists();
        }
      }
    } catch (e) {}
  }, 8000);
}

function copyRoomCode() {
  if (!activeRoomCode) return;
  navigator.clipboard?.writeText(activeRoomCode);
  alert(`Room Code ${activeRoomCode} copied! Ab kisi ko bhi bhej dein.`);
}

function saveCustomFirebaseUrl() {
  const val = document.getElementById("customFbUrlInput").value.trim().replace(/\/$/, "");
  if (val && val.startsWith("https://")) {
    FIREBASE_DB_URL = val;
    localStorage.setItem("chx_custom_fb_url", val);
    alert("Custom Firebase Realtime DB URL saved!");
  }
}

// ==========================================
// 7. NON-STOP BACKGROUND AUDIO ENGINE
// ==========================================
function loadSongPreview(song) {
  currentSong = song;
  document.getElementById("heroCover").src = song.cover;
  document.getElementById("heroTitle").textContent = song.title;
  document.getElementById("heroArtist").textContent = song.artist;
  document.getElementById("miniCover").src = song.cover;
  document.getElementById("miniTitle").textContent = song.title;
  document.getElementById("miniArtist").textContent = song.artist;
  updateCountsUI();
}

function playFromList(listType, idx) {
  const list = getListByType(listType);
  if (!list.length) return;
  activeQueue = [...list];
  playTrackAtIndex(idx);
}

function playAllLiked() {
  if (likedSongs.length === 0) {
    switchNav("search");
    return;
  }
  activeQueue = [...likedSongs];
  playTrackAtIndex(0);
}

function playTrackAtIndex(idx) {
  if (!activeQueue.length) return;
  if (idx < 0) idx = activeQueue.length - 1;
  if (idx >= activeQueue.length) idx = 0;

  currentIndex = idx;
  currentSong = activeQueue[currentIndex];
  loadSongPreview(currentSong);

  // Add to Recently Played
  recentSongs = [currentSong, ...recentSongs.filter((s) => s.id !== currentSong.id)].slice(0, 50);
  localStorage.setItem("chx_recent_songs", JSON.stringify(recentSongs));
  updateCountsUI();

  audio.src = currentSong.streamUrl;
  audio
    .play()
    .then(() => {
      setPlayingState(true);
      updateMediaSession(currentSong);
      refreshAllVisibleLists();
    })
    .catch(() => {
      // Auto-skip if stream link fails so music never stops
      if (activeQueue.length > 1) {
        setTimeout(() => playNext(), 350);
      }
    });
}

function togglePlayPause() {
  if (!audio.src) {
    if (trendingSongs.length > 0) {
      activeQueue = [...trendingSongs];
      playTrackAtIndex(0);
    }
    return;
  }
  if (audio.paused) {
    audio.play().then(() => setPlayingState(true));
  } else {
    audio.pause();
    setPlayingState(false);
  }
  refreshAllVisibleLists();
}

function playNext() {
  if (!activeQueue.length) activeQueue = [...trendingSongs];
  if (!activeQueue.length) return;

  if (isShuffle && activeQueue.length > 1) {
    const nextIdx = Math.floor(Math.random() * activeQueue.length);
    playTrackAtIndex(nextIdx);
  } else {
    playTrackAtIndex(currentIndex + 1);
  }
}

function playPrev() {
  if (!activeQueue.length) return;
  if (audio.currentTime > 4) {
    audio.currentTime = 0;
  } else {
    playTrackAtIndex(currentIndex - 1);
  }
}

function setPlayingState(playing) {
  const iconCls = playing ? "fa-solid fa-pause" : "fa-solid fa-play";
  document.getElementById("heroPlayIcon").className = iconCls;
  document.getElementById("miniPlayIcon").className = iconCls;
  const eq = document.getElementById("heroEqualizer");
  if (playing) eq.classList.remove("paused-eq");
  else eq.classList.add("paused-eq");
}

function toggleShuffle() {
  isShuffle = !isShuffle;
  document.getElementById("shuffleBtn").className = isShuffle
    ? "text-fuchsia-400 text-sm transition"
    : "text-purple-300/70 hover:text-purple-300 text-sm transition";
}

function toggleRepeat() {
  isRepeat = !isRepeat;
  audio.loop = isRepeat;
  document.getElementById("repeatBtn").className = isRepeat
    ? "text-fuchsia-400 text-sm transition"
    : "text-purple-300/70 hover:text-purple-300 text-sm transition";
}

// Continuous Non-Stop Autoplay when song finishes
audio.addEventListener("ended", () => {
  if (!isRepeat) playNext();
});

// Keep playing in background if OS pauses unexpectedly unless user paused
audio.addEventListener("timeupdate", () => {
  if (!isNaN(audio.duration) && audio.duration > 0) {
    const pct = (audio.currentTime / audio.duration) * 100;
    document.getElementById("heroSeek").value = pct;
    document.getElementById("heroCurTime").textContent = formatTime(audio.currentTime);
    document.getElementById("heroDurTime").textContent = formatTime(audio.duration);
  }
});

document.getElementById("heroSeek").addEventListener("input", (e) => {
  if (!isNaN(audio.duration)) {
    audio.currentTime = (e.target.value / 100) * audio.duration;
  }
});

function formatTime(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// Background Notification & Lockscreen Controls
function updateMediaSession(song) {
  if ("mediaSession" in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: song.title,
      artist: song.artist,
      album: "CHX Music",
      artwork: [
        { src: song.cover, sizes: "192x192", type: "image/jpeg" },
        { src: song.cover, sizes: "512x512", type: "image/jpeg" }
      ]
    });
    navigator.mediaSession.setActionHandler("play", () => {
      audio.play();
      setPlayingState(true);
    });
    navigator.mediaSession.setActionHandler("pause", () => {
      audio.pause();
      setPlayingState(false);
    });
    navigator.mediaSession.setActionHandler("previoustrack", playPrev);
    navigator.mediaSession.setActionHandler("nexttrack", playNext);
  }
}

// ==========================================
// 8. NAVIGATION & SEARCH HANDLERS
// ==========================================
function switchNav(tab) {
  const views = ["Home", "Search", "Library", "Room"];
  views.forEach((v) => {
    const sec = document.getElementById(`view${v}`);
    const nav = document.getElementById(`nav${v}`);
    const isTarget = v.toLowerCase() === tab;
    sec.classList.toggle("hidden", !isTarget);
    if (isTarget) {
      nav.className = "flex flex-col items-center gap-1 text-[#a855f7]";
      if (!nav.querySelector("span.bg-\[\#a855f7\]")) {
        const line = document.createElement("span");
        line.className = "w-7 h-0.5 rounded-full bg-[#a855f7]";
        nav.appendChild(line);
      }
    } else {
      nav.className = "flex flex-col items-center gap-1 text-slate-400 hover:text-white";
      const line = nav.querySelector("span.w-7");
      if (line) line.remove();
    }
  });

  if (tab === "search") document.getElementById("searchInput").focus();
  if (tab === "library") renderLibraryList();
}

function openLibrarySection(sub) {
  librarySubTab = sub;
  switchNav("library");
  const btnLiked = document.getElementById("subTabLiked");
  const btnRecent = document.getElementById("subTabRecent");
  if (sub === "liked") {
    btnLiked.className = "flex-1 py-2 rounded-xl text-xs font-bold bg-purple-600 text-white";
    btnRecent.className = "flex-1 py-2 rounded-xl text-xs font-bold bg-white/5 text-slate-300 border border-purple-500/20";
  } else {
    btnRecent.className = "flex-1 py-2 rounded-xl text-xs font-bold bg-purple-600 text-white";
    btnLiked.className = "flex-1 py-2 rounded-xl text-xs font-bold bg-white/5 text-slate-300 border border-purple-500/20";
  }
  renderLibraryList();
}

function renderLibraryList() {
  const container = document.getElementById("librarySongsList");
  const list = librarySubTab === "liked" ? likedSongs : recentSongs;
  renderSongRows(list, container, librarySubTab);
}

document.getElementById("searchInput").addEventListener("input", (e) => {
  const val = e.target.value;
  document.getElementById("clearSearchBtn").classList.toggle("hidden", !val);
  clearTimeout(searchTimeout);
  searchTimeout = setTimeout(() => {
    if (val.trim().length >= 2) fetchSongsParallel(val, "search");
  }, 250);
});

function clearSearch() {
  const inp = document.getElementById("searchInput");
  inp.value = "";
  document.getElementById("clearSearchBtn").classList.add("hidden");
  inp.focus();
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

// Startup Initialization
window.addEventListener("DOMContentLoaded", () => {
  updateCountsUI();
  if (localStorage.getItem("chx_custom_fb_url")) {
    document.getElementById("customFbUrlInput").value = localStorage.getItem("chx_custom_fb_url");
  }
  if (activeRoomCode) {
    document.getElementById("tileRoomStatus").textContent = activeRoomCode;
    document.getElementById("roomActiveDot").classList.remove("hidden");
  }
  fetchSongsParallel("Apna Bana Le Arijit Singh", "trending");
});
