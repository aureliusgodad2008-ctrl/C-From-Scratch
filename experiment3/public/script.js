/*
 * script.js — Frontend Controller for Mumbai AQI & Industrial Emission Auditor
 *
 * Responsibilities:
 *   1. Renders interactive Three.js 3D city skyline & AQI airflow backdrop (with 2D Canvas fallback & hidden-tab pause).
 *   2. Calls Server.java /api/* endpoints (backed by compiled C `aqi_system --json`) via fetch().
 *   3. Fetches live & 30-day atmospheric history from Open-Meteo (with dynamic geocoding).
 *   4. Renders interactive Chart.js graphs, health guidance cards, CSV exports, and Official CRUD.
 */

/* In-memory session token plus cross-page HttpOnly cookie sync flag */
let officialSessionToken = null;
let officialAuthenticated = false;
function isOfficialActive() { return Boolean(officialSessionToken || officialAuthenticated); }

const SETTINGS_STORAGE_KEY = 'aqi_user_settings_v1';
const SMOKE_COLOR_PRESETS = {
    cyan:    { label: 'Cyan',    hex: '#38bdf8', rgb: [0.22, 0.74, 0.97], textRgb: '56, 189, 248' },
    violet:  { label: 'Violet',  hex: '#a855f7', rgb: [0.66, 0.33, 0.97], textRgb: '168, 85, 247' },
    emerald: { label: 'Emerald', hex: '#22c55e', rgb: [0.13, 0.77, 0.37], textRgb: '34, 197, 94' },
    amber:   { label: 'Amber',   hex: '#f59e0b', rgb: [0.96, 0.62, 0.04], textRgb: '245, 158, 11' },
    coral:   { label: 'Coral',   hex: '#f43f5e', rgb: [0.96, 0.25, 0.37], textRgb: '244, 63, 94' },
    slate:   { label: 'Slate',   hex: '#94a3b8', rgb: [0.58, 0.64, 0.72], textRgb: '148, 163, 184' }
};

function getSelectedSmokePalette() {
    const keys = Array.isArray(userSettings.smokeColors)
        ? userSettings.smokeColors.filter(k => SMOKE_COLOR_PRESETS[k])
        : [];
    return (keys.length > 0 ? keys : ['cyan', 'violet', 'amber']).map(k => SMOKE_COLOR_PRESETS[k]);
}

const DEFAULT_SETTINGS = {
    theme: 'midnight',
    bgStyle: 'auto',
    defaultCity: 'ALL',
    healthProfile: 'general',
    alertThreshold: 150,
    smoke: true,
    smokeTrail: true,
    dustTrail: true,
    smokeColors: ['cyan', 'violet', 'amber'],
    showcase3d: true,
    compact: false,
    autoRefreshMin: 0
};
const HEALTH_PROFILE_META = {
    general: { label: 'General Citizen', cardId: null, safeCap: 100 },
    asthma:  { label: 'Asthma / Cardiac Care', cardId: 'advSensitive', safeCap: 50 },
    kids:    { label: 'Kids & Schools', cardId: 'advKids', safeCap: 100 },
    senior:  { label: 'Senior / Elderly', cardId: 'advSensitive', safeCap: 50 },
    athlete: { label: 'Outdoor Runner / Athlete', cardId: 'advExercise', safeCap: 100 }
};

function isLightSurface() {
    if (userSettings.bgStyle === 'sky') return true;
    if (userSettings.bgStyle && userSettings.bgStyle !== 'auto') return false;
    return userSettings.theme === 'light';
}

function getActiveBackdropColors() {
    const key = (userSettings.bgStyle && userSettings.bgStyle !== 'auto')
        ? userSettings.bgStyle
        : (userSettings.theme || 'midnight');
    const palettes = {
        midnight: { bgHex: '#0B0F19', bg: [0.043, 0.059, 0.098], core: [0.220, 0.290, 0.380], wisp: [0.500, 0.580, 0.690], mix: 0.38, coreRgba: 'rgba(56, 74, 97, ', wispRgba: 'rgba(128, 148, 176, ' },
        ocean:    { bgHex: '#072247', bg: [0.027, 0.133, 0.278], core: [0.055, 0.340, 0.600], wisp: [0.220, 0.741, 0.973], mix: 0.42, coreRgba: 'rgba(14, 87, 153, ', wispRgba: 'rgba(56, 189, 248, ' },
        cobalt:   { bgHex: '#0b2d69', bg: [0.043, 0.176, 0.412], core: [0.145, 0.388, 0.922], wisp: [0.380, 0.690, 0.980], mix: 0.44, coreRgba: 'rgba(37, 99, 235, ', wispRgba: 'rgba(97, 176, 250, ' },
        contrast: { bgHex: '#010205', bg: [0.005, 0.008, 0.020], core: [0.160, 0.240, 0.360], wisp: [0.490, 0.760, 0.960], mix: 0.36, coreRgba: 'rgba(41, 61, 92, ', wispRgba: 'rgba(125, 194, 245, ' },
        obsidian: { bgHex: '#03050a', bg: [0.012, 0.020, 0.039], core: [0.200, 0.270, 0.360], wisp: [0.480, 0.580, 0.700], mix: 0.38, coreRgba: 'rgba(51, 69, 92, ', wispRgba: 'rgba(122, 148, 179, ' },
        light:    { bgHex: '#e8f1fb', bg: [0.910, 0.945, 0.984], core: [0.576, 0.773, 0.984], wisp: [0.749, 0.859, 0.996], mix: 0.32, coreRgba: 'rgba(147, 197, 253, ', wispRgba: 'rgba(191, 219, 254, ' },
        sky:      { bgHex: '#e2eefb', bg: [0.886, 0.933, 0.984], core: [0.576, 0.773, 0.984], wisp: [0.749, 0.859, 0.996], mix: 0.32, coreRgba: 'rgba(147, 197, 253, ', wispRgba: 'rgba(191, 219, 254, ' }
    };
    return palettes[key] || palettes.midnight;
}

function loadUserSettings() {
    try {
        const parsed = JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) || '{}');
        const merged = { ...DEFAULT_SETTINGS, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
        if (!Array.isArray(merged.smokeColors) || merged.smokeColors.filter(k => SMOKE_COLOR_PRESETS[k]).length === 0) {
            merged.smokeColors = [...DEFAULT_SETTINGS.smokeColors];
        } else {
            merged.smokeColors = merged.smokeColors.filter(k => SMOKE_COLOR_PRESETS[k]);
        }
        return merged;
    } catch (_) {
        return { ...DEFAULT_SETTINGS, smokeColors: [...DEFAULT_SETTINGS.smokeColors] };
    }
}

function saveUserSettings() {
    try { localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(userSettings)); } catch (_) {}
}

const smokeResumers = [];
const smokeTrailResumers = [];
const dustTrailResumers = [];
const showcaseResumers = [];
function applyUserSettings() {
    const root = document.documentElement;
    if (!root) return;
    root.dataset.theme = userSettings.theme || 'midnight';
    root.dataset.bg = userSettings.bgStyle || 'auto';
    root.dataset.surface = isLightSurface() ? 'light' : 'dark';
    root.classList.toggle('smoke-off', !userSettings.smoke);
    root.classList.toggle('smoke-trail-off', userSettings.smokeTrail === false);
    root.classList.toggle('dust-off', userSettings.dustTrail === false);
    root.classList.toggle('density-compact', Boolean(userSettings.compact));

    const showcaseEl = document.getElementById('cityShowcaseCard');
    if (showcaseEl) showcaseEl.classList.toggle('hidden', userSettings.showcase3d === false);

    if (userSettings.smoke) {
        smokeResumers.forEach(fn => { try { fn(); } catch (_) {} });
    }
    if (userSettings.smokeTrail !== false) {
        smokeTrailResumers.forEach(fn => { try { fn(); } catch (_) {} });
    }
    if (userSettings.dustTrail !== false) {
        dustTrailResumers.forEach(fn => { try { fn(); } catch (_) {} });
    }
    if (userSettings.showcase3d !== false) {
        showcaseResumers.forEach(fn => { try { fn(); } catch (_) {} });
    }
}

let userSettings = loadUserSettings();
applyUserSettings();

let stationsCache = [];
let alertsCache = [];
let industriesCache = [];
let citySummariesCache = [];
let availableCitiesCache = [];
let currentCityFilter = 'ALL';
let cityBarChart = null;
let historyLineChart = null;
let pollutantBarChart = null;
let currentHistoryDays = 7;
let currentHistoryMetric = 'aqi';
let lastHistoryDailyData = [];
let lastPollutantRows = [];
let lastDetailState = null;
let lastReportData = null;
let autoRefreshTimerId = null;
let hasShownThresholdAlert = false;

/* Built-in coordinate lookup for all 6 seeded Indian cities & 48 localities (plus geocoding fallback) */
const INDIA_COORDS_BY_NAME = {
    /* Mumbai */
    "colaba": { lat: 18.9067, lon: 72.8147 },
    "navy nagar": { lat: 18.8980, lon: 72.8095 },
    "borivali": { lat: 19.2288, lon: 72.8541 },
    "kurla": { lat: 19.0726, lon: 72.8794 },
    "worli": { lat: 19.0176, lon: 72.8150 },
    "mulund": { lat: 19.1726, lon: 72.9425 },
    "sion": { lat: 19.0434, lon: 72.8633 },
    "malad": { lat: 19.1874, lon: 72.8484 },
    "bandra": { lat: 19.0653, lon: 72.8687 },
    "andheri": { lat: 19.1136, lon: 72.8697 },
    "deonar": { lat: 19.0468, lon: 72.9154 },
    "powai": { lat: 19.1197, lon: 72.9051 },
    "chembur": { lat: 19.0522, lon: 72.9005 },
    "ghatkopar": { lat: 19.0860, lon: 72.9090 },
    "vikhroli": { lat: 19.1105, lon: 72.9278 },
    "kandivali": { lat: 19.2045, lon: 72.8520 },
    "byculla": { lat: 18.9750, lon: 72.8295 },
    "mazgaon": { lat: 18.9690, lon: 72.8422 },
    "vile parle": { lat: 19.0990, lon: 72.8440 },
    /* Delhi */
    "anand vihar": { lat: 28.6469, lon: 77.3160 },
    "rk puram": { lat: 28.5660, lon: 77.1767 },
    "dwarka": { lat: 28.5921, lon: 77.0460 },
    "punjabi bagh": { lat: 28.6619, lon: 77.1242 },
    "ito": { lat: 28.6289, lon: 77.2405 },
    "rohini": { lat: 28.7041, lon: 77.1025 },
    "connaught place": { lat: 28.6315, lon: 77.2167 },
    "okhla": { lat: 28.5355, lon: 77.2732 },
    /* Bengaluru */
    "whitefield": { lat: 12.9698, lon: 77.7500 },
    "silk board": { lat: 12.9177, lon: 77.6238 },
    "hebbal": { lat: 13.0358, lon: 77.5970 },
    "jayanagar": { lat: 12.9308, lon: 77.5838 },
    "peenya": { lat: 13.0285, lon: 77.5197 },
    "koramangala": { lat: 12.9352, lon: 77.6245 },
    "indiranagar": { lat: 12.9784, lon: 77.6408 },
    "electronic city": { lat: 12.8452, lon: 77.6602 },
    /* Pune */
    "shivajinagar": { lat: 18.5308, lon: 73.8475 },
    "hadapsar": { lat: 18.5089, lon: 73.9259 },
    "hinjewadi": { lat: 18.5913, lon: 73.7389 },
    "kothrud": { lat: 18.5074, lon: 73.8077 },
    "pimpri": { lat: 18.6298, lon: 73.7997 },
    "baner": { lat: 18.5590, lon: 73.7868 },
    "viman nagar": { lat: 18.5679, lon: 73.9143 },
    "wakad": { lat: 18.5987, lon: 73.7688 },
    /* Chennai */
    "velachery": { lat: 12.9815, lon: 80.2180 },
    "manali": { lat: 13.1667, lon: 80.2667 },
    "adyar": { lat: 13.0012, lon: 80.2565 },
    "anna nagar": { lat: 13.0850, lon: 80.2101 },
    "guindy": { lat: 13.0067, lon: 80.2206 },
    "t. nagar": { lat: 13.0418, lon: 80.2341 },
    "tambaram": { lat: 12.9249, lon: 80.1000 },
    "perambur": { lat: 13.1188, lon: 80.2332 },
    /* Hyderabad */
    "jubilee hills": { lat: 17.4326, lon: 78.4071 },
    "sanathnagar": { lat: 17.4563, lon: 78.4437 },
    "gachibowli": { lat: 17.4401, lon: 78.3489 },
    "secunderabad": { lat: 17.4399, lon: 78.4983 },
    "uppal": { lat: 17.4023, lon: 78.5602 },
    "banjara hills": { lat: 17.4156, lon: 78.4347 },
    "madhapur": { lat: 17.4486, lon: 78.3908 },
    "kukatpally": { lat: 17.4849, lon: 78.4138 },
    /* City Fallbacks */
    "mumbai": { lat: 19.0760, lon: 72.8777 },
    "delhi": { lat: 28.6139, lon: 77.2090 },
    "bengaluru": { lat: 12.9716, lon: 77.5946 },
    "pune": { lat: 18.5204, lon: 73.8567 },
    "chennai": { lat: 13.0827, lon: 80.2707 },
    "hyderabad": { lat: 17.3850, lon: 78.4867 }
};

/* ---------------- THREE.JS 3D CITY SKYLINE & ATMOSPHERIC AIRFLOW BACKDROP ---------------- */
const threeBgState = {
    city: 'ALL',
    aqi: 126
};

function setThreeBackdropState(city, aqi) {
    if (city) threeBgState.city = city;
    if (aqi != null && !isNaN(Number(aqi))) threeBgState.aqi = Number(aqi);
}

function getThreeThemePalette() {
    const key = (userSettings.bgStyle && userSettings.bgStyle !== 'auto')
        ? userSettings.bgStyle
        : (userSettings.theme || 'midnight');
    const palettes = {
        midnight: { sky: 0x070b14, fogDensity: 0.0112, bldg: 0x0f1a30, water: 0x060d1c, grid: 0x38bdf8, gridOp: 0.12, emissiveInt: 0.92, isLight: false },
        ocean:    { sky: 0x061b3d, fogDensity: 0.0108, bldg: 0x0c2854, water: 0x041530, grid: 0x38bdf8, gridOp: 0.16, emissiveInt: 0.98, isLight: false },
        cobalt:   { sky: 0x092356, fogDensity: 0.0105, bldg: 0x10306e, water: 0x06183d, grid: 0x60a5fa, gridOp: 0.18, emissiveInt: 1.04, isLight: false },
        contrast: { sky: 0x020308, fogDensity: 0.0118, bldg: 0x0a0d16, water: 0x02040a, grid: 0x7dd3fc, gridOp: 0.16, emissiveInt: 1.12, isLight: false },
        obsidian: { sky: 0x03050a, fogDensity: 0.0118, bldg: 0x0b101c, water: 0x03050c, grid: 0x38bdf8, gridOp: 0.11, emissiveInt: 0.88, isLight: false },
        light:    { sky: 0xdce8f5, fogDensity: 0.0135, bldg: 0x94a9c4, water: 0xc2d6ec, grid: 0x0284c7, gridOp: 0.18, emissiveInt: 0.25, isLight: true },
        sky:      { sky: 0xdbe9f8, fogDensity: 0.0135, bldg: 0x90a8c7, water: 0xc0d5eb, grid: 0x0284c7, gridOp: 0.18, emissiveInt: 0.25, isLight: true }
    };
    return palettes[key] || palettes.midnight;
}

function getAqiAirflowColors(aqi) {
    const v = Number(aqi);
    if (isNaN(v) || v <= 100) return { a: 0x38bdf8, b: 0x22c55e }; /* Cyan & Emerald */
    if (v <= 200) return { a: 0x38bdf8, b: 0xeab308 };             /* Electric Cyan & Amber */
    return { a: 0xa855f7, b: 0xef4444 };                           /* Violet & Coral-Red */
}

function createWindowGridTexture() {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 256;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#070b14';
    ctx.fillRect(0, 0, c.width, c.height);

    for (let y = 10; y < c.height - 6; y += 10) {
        for (let x = 8; x < c.width - 8; x += 12) {
            const seed = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
            const r = seed - Math.floor(seed);
            if (r > 0.60) {
                ctx.fillStyle = r > 0.80 ? '#38bdf8' : '#f59e0b';
                ctx.globalAlpha = 0.55 + (r - 0.60) * 1.1;
                ctx.fillRect(x, y, 6, 4);
            } else if (r > 0.45) {
                ctx.fillStyle = '#64748b';
                ctx.globalAlpha = 0.22;
                ctx.fillRect(x, y, 6, 4);
            }
        }
    }
    ctx.globalAlpha = 1;
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    return tex;
}

function createGlowDotTexture() {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.3, 'rgba(255,255,255,0.65)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
}

function initFluidSmoke() {
    const canvas = document.getElementById('fluidSmokeCanvas');
    if (!canvas) return;

    let ok = false;
    try { ok = startThreeCityBackdrop(canvas); } catch (e) { ok = false; }
    if (!ok) {
        function sizeCanvas() {
            canvas.width = Math.max(1, window.innerWidth);
            canvas.height = Math.max(1, window.innerHeight);
        }
        sizeCanvas();
        window.addEventListener('resize', sizeCanvas);
        start2DSmokeFallback(canvas);
    }
}

function startThreeCityBackdrop(canvas) {
    if (typeof THREE === 'undefined') return false;

    const renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: false,
        powerPreference: 'high-performance'
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight, false);

    const initPal = getThreeThemePalette();
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(initPal.sky);
    scene.fog = new THREE.FogExp2(initPal.sky, initPal.fogDensity);

    const camera = new THREE.PerspectiveCamera(
        52,
        Math.max(1, window.innerWidth) / Math.max(1, window.innerHeight),
        0.5,
        280
    );
    camera.position.set(0, 17, 62);

    /* Balanced lighting — soft atmospheric hemisphere + key + cool rim */
    const hemiLight = new THREE.HemisphereLight(
        initPal.isLight ? 0xe0f2fe : 0x9ec5f8,
        initPal.isLight ? 0x94a3b8 : 0x1e293b,
        initPal.isLight ? 1.05 : 0.85
    );
    const ambientLight = new THREE.AmbientLight(initPal.isLight ? 0xf1f5f9 : 0x8fb4e8, initPal.isLight ? 0.55 : 0.42);
    const keyLight = new THREE.DirectionalLight(initPal.isLight ? 0xfff7ed : 0xdbeafe, initPal.isLight ? 1.05 : 1.25);
    keyLight.position.set(42, 62, 38);
    const fillLight = new THREE.DirectionalLight(initPal.isLight ? 0xbae6fd : 0xf6c992, initPal.isLight ? 0.35 : 0.38);
    fillLight.position.set(-48, 28, 32);
    const rimLight = new THREE.DirectionalLight(0x60a5fa, initPal.isLight ? 0.32 : 0.62);
    rimLight.position.set(-34, 30, -46);
    scene.add(hemiLight, ambientLight, keyLight, fillLight, rimLight);

    /* Dark reflective coastal water plane + faint cyan coordinate grid */
    const waterGeo = new THREE.PlaneGeometry(280, 260);
    const waterMat = new THREE.MeshStandardMaterial({
        color: initPal.water,
        metalness: 0.78,
        roughness: 0.24
    });
    const waterPlane = new THREE.Mesh(waterGeo, waterMat);
    waterPlane.rotation.x = -Math.PI / 2;
    waterPlane.position.y = 0;
    scene.add(waterPlane);

    const gridHelper = new THREE.GridHelper(220, 44, initPal.grid, initPal.grid);
    const gridMats = Array.isArray(gridHelper.material) ? gridHelper.material : [gridHelper.material];
    gridMats.forEach(m => { m.transparent = true; m.opacity = initPal.gridOp; });
    gridHelper.position.y = 0.04;
    scene.add(gridHelper);

    /* Procedural InstancedMesh City Skyline */
    const winTex = createWindowGridTexture();
    const towerGeo = new THREE.BoxGeometry(1, 1, 1);
    const towerMat = new THREE.MeshStandardMaterial({
        color: initPal.bldg,
        emissive: 0xffffff,
        emissiveMap: winTex,
        emissiveIntensity: initPal.emissiveInt,
        metalness: 0.55,
        roughness: 0.42
    });
    const crownMat = new THREE.MeshStandardMaterial({
        color: 0x162642,
        metalness: 0.7,
        roughness: 0.35
    });
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.85 });

    const BLDG_COUNT = 180;
    const crownMeta = [];
    const beaconMeta = [];
    const bldgData = [];
    const dummy = new THREE.Object3D();

    /* Deterministic pseudo-random helper for consistent skyline framing */
    const rand = (seed) => {
        const s = Math.sin(seed * 91.3458 + 14.13) * 47453.5453;
        return s - Math.floor(s);
    };

    for (let i = 0; i < BLDG_COUNT; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        const lane = rand(i + 1);
        const x = lane < 0.72
            ? side * (16 + rand(i + 17) * 58)
            : (rand(i + 31) - 0.5) * 140;
        const z = lane < 0.72
            ? -8 - rand(i + 47) * 86
            : -42 - rand(i + 61) * 68;
        const w = 2.2 + rand(i + 73) * 4.4;
        const d = 2.2 + rand(i + 89) * 4.4;
        const distFade = Math.max(0.45, 1.0 - Math.abs(x) / 115);
        const h = (5.0 + Math.pow(rand(i + 101), 1.65) * 28.0) * distFade;
        bldgData.push({ x, z, w, d, h });
        if (h > 13.5) crownMeta.push({ x, z, w: w * 0.62, d: d * 0.62, h: 1.6 + rand(i + 113) * 2.8, baseH: h });
        if (h > 19.0 && beaconMeta.length < 36) beaconMeta.push({ x, z, y: h + 3.4 });
    }

    const towersMesh = new THREE.InstancedMesh(towerGeo, towerMat, BLDG_COUNT);
    const crownsMesh = new THREE.InstancedMesh(towerGeo, crownMat, crownMeta.length);
    const beaconsMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.28, 8, 8), beaconMat, beaconMeta.length);

    function applySkylineHeights(heightMult) {
        for (let i = 0; i < bldgData.length; i++) {
            const b = bldgData[i];
            const sh = b.h * heightMult;
            dummy.position.set(b.x, sh * 0.5, b.z);
            dummy.scale.set(b.w, sh, b.d);
            dummy.rotation.set(0, 0, 0);
            dummy.updateMatrix();
            towersMesh.setMatrixAt(i, dummy.matrix);
        }
        towersMesh.instanceMatrix.needsUpdate = true;

        for (let i = 0; i < crownMeta.length; i++) {
            const cr = crownMeta[i];
            const topY = cr.baseH * heightMult;
            dummy.position.set(cr.x, topY + cr.h * 0.5, cr.z);
            dummy.scale.set(cr.w, cr.h, cr.d);
            dummy.updateMatrix();
            crownsMesh.setMatrixAt(i, dummy.matrix);
        }
        crownsMesh.instanceMatrix.needsUpdate = true;

        for (let i = 0; i < beaconMeta.length; i++) {
            const bc = beaconMeta[i];
            dummy.position.set(bc.x, bc.y * heightMult, bc.z);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            beaconsMesh.setMatrixAt(i, dummy.matrix);
        }
        beaconsMesh.instanceMatrix.needsUpdate = true;
    }
    applySkylineHeights(1.0);
    scene.add(towersMesh, crownsMesh, beaconsMesh);

    /* Coastal Suspension Bridge Group (ALL, Mumbai, Chennai) */
    const coastalGroup = new THREE.Group();
    const bridgeDeckMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.72 });
    const pylonMat = new THREE.MeshStandardMaterial({ color: 0x1e3a5f, metalness: 0.75, roughness: 0.35 });

    const deck = new THREE.Mesh(new THREE.BoxGeometry(84, 0.38, 1.5), bridgeDeckMat);
    deck.position.set(0, 3.6, -2);
    coastalGroup.add(deck);

    const cablePts = [];
    [-19, 19].forEach(px => {
        [-0.7, 0.7].forEach(pz => {
            const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.42, 16.5, 6), pylonMat);
            leg.position.set(px, 8.2, -2 + pz);
            leg.rotation.x = pz > 0 ? -0.04 : 0.04;
            coastalGroup.add(leg);
        });
        const cross = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.4, 2.0), bridgeDeckMat);
        cross.position.set(px, 12.2, -2);
        coastalGroup.add(cross);

        for (let s = -4; s <= 4; s++) {
            if (s === 0) continue;
            const deckX = px + s * 3.8;
            cablePts.push(px, 15.8, -2, deckX, 3.7, -2);
        }
    });
    const cableGeo = new THREE.BufferGeometry();
    cableGeo.setAttribute('position', new THREE.Float32BufferAttribute(cablePts, 3));
    const cableMat = new THREE.LineBasicMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.48 });
    coastalGroup.add(new THREE.LineSegments(cableGeo, cableMat));
    scene.add(coastalGroup);

    /* Inland Ring-Road Light Trails Group (Delhi, Bengaluru, Pune, Hyderabad) */
    const inlandGroup = new THREE.Group();
    const ringMatA = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.46 });
    const ringMatB = new THREE.MeshBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.36 });
    [16, 26, 38].forEach((radius, idx) => {
        const ring = new THREE.Mesh(
            new THREE.RingGeometry(radius, radius + 0.32, 64),
            idx === 1 ? ringMatB : ringMatA
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(0, 0.14, -22);
        inlandGroup.add(ring);
    });
    inlandGroup.visible = false;
    scene.add(inlandGroup);

    /* 5 Smooth Undulating AQI-Reactive 3D Airflow Ribbons */
    const ribbons = [];
    const RIBBON_COUNT = 5;
    const SEGMENTS = 44;
    for (let r = 0; r < RIBBON_COUNT; r++) {
        const baseY = 6.5 + r * 3.1;
        const baseZ = -26 + r * 9.5;
        const geo = new THREE.BufferGeometry();
        const positions = new Float32Array((SEGMENTS + 1) * 2 * 3);
        const indices = [];
        for (let s = 0; s < SEGMENTS; s++) {
            const a = s * 2;
            const b = a + 1;
            const c = a + 2;
            const d = a + 3;
            indices.push(a, c, b, b, c, d);
        }
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geo.setIndex(indices);

        const mat = new THREE.MeshBasicMaterial({
            color: 0x38bdf8,
            transparent: true,
            opacity: r % 2 === 0 ? 0.22 : 0.16,
            side: THREE.DoubleSide,
            depthWrite: false,
            blending: THREE.AdditiveBlending
        });
        const mesh = new THREE.Mesh(geo, mat);
        scene.add(mesh);
        ribbons.push({ mesh, geo, mat, baseY, baseZ, phase: r * 1.35, width: 1.45 + (r % 2) * 0.55 });
    }

    /* Floating Sensor / Atmospheric Particulate Nodes + Faint Telemetry Lines (kept safely away from camera lens) */
    const NODE_COUNT = 68;
    const nodeBase = [];
    const nodePos = new Float32Array(NODE_COUNT * 3);
    for (let i = 0; i < NODE_COUNT; i++) {
        const nx = (rand(i + 211) - 0.5) * 108;
        const ny = 10.0 + rand(i + 223) * 20.0;
        const nz = -48 + rand(i + 239) * 58;
        nodeBase.push({ x: nx, y: ny, z: nz, speed: 0.4 + rand(i + 251) * 0.9, phase: rand(i + 263) * Math.PI * 2 });
        nodePos[i * 3] = nx;
        nodePos[i * 3 + 1] = ny;
        nodePos[i * 3 + 2] = nz;
    }
    const nodeGeo = new THREE.BufferGeometry();
    nodeGeo.setAttribute('position', new THREE.BufferAttribute(nodePos, 3));
    const nodeMat = new THREE.PointsMaterial({
        size: 0.72,
        map: createGlowDotTexture(),
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.46,
        depthWrite: false,
        blending: THREE.AdditiveBlending
    });
    const nodePoints = new THREE.Points(nodeGeo, nodeMat);
    scene.add(nodePoints);

    const MAX_LINKS = 120;
    const linkPos = new Float32Array(MAX_LINKS * 6);
    const linkGeo = new THREE.BufferGeometry();
    linkGeo.setAttribute('position', new THREE.BufferAttribute(linkPos, 3));
    linkGeo.setDrawRange(0, 0);
    const linkMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.14 });
    const telemetryLines = new THREE.LineSegments(linkGeo, linkMat);
    scene.add(telemetryLines);

    /* FBX Rotating 3D Mumbai City Container (loaded asynchronously; procedural skyline remains as instant fallback) */
    const prefersReducedMotion = Boolean(
        window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
    const fbxCityPivot = new THREE.Group();
    fbxCityPivot.visible = false;
    scene.add(fbxCityPivot);
    const fbxLayerRefs = {
        loaded: false,
        buildings: [],
        terrain: [],
        water: [],
        bridges: [],
        trees: []
    };

    /* Subtle architectural palettes per urban FBX building category */
    const ARCH_PALETTES = {
        commercial: [0x4b6e8c, 0x3f6f7b, 0x5d7a94, 0x3a4859, 0x56738a, 0x6f8599, 0x436073, 0x8b7e74],
        residential: [0xb49f88, 0x997967, 0x6d7f92, 0x8e8378, 0x517080, 0xa89b8d, 0x7a8c8a, 0x56616e],
        public:      [0x7f8fa0, 0x4e7580, 0xa59985, 0x5b728c, 0x8b98a6, 0x6e8580],
        other:       [0x485666, 0x5a6e82, 0x3f4c5c, 0x4a6f75, 0x7d7268, 0x647486]
    };

    function colorizeAndBoxMapBuildingGeometry(rawGeo, paletteHex, isZUp) {
        let geo = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo.clone();
        if (!geo.attributes.normal) geo.computeVertexNormals();
        const pos = geo.attributes.position;
        const vCount = pos.count;
        const triCount = Math.floor(vCount / 3);
        if (triCount <= 0) return geo;

        /* Determine real-world vertical extent for subtle base-to-roof depth shading */
        geo.computeBoundingBox();
        const bb = geo.boundingBox;
        const minH = bb ? (isZUp ? bb.min.z : bb.min.y) : 0;
        const spanH = bb ? Math.max(1, isZUp ? (bb.max.z - bb.min.z) : (bb.max.y - bb.min.y)) : 50;

        /* Assign cohesive color per individual building shell using iterative union-find */
        const parent = new Int32Array(triCount);
        for (let i = 0; i < triCount; i++) parent[i] = i;
        const find = (x) => {
            while (parent[x] !== x) {
                parent[x] = parent[parent[x]];
                x = parent[x];
            }
            return x;
        };
        const union = (a, b) => {
            const ra = find(a);
            const rb = find(b);
            if (ra !== rb) parent[rb] = ra;
        };

        const useUnionFind = triCount <= 220000;
        if (useUnionFind) {
            const vMap = new Map();
            const q = 4; /* 0.25m quantization merges shared corners of the same building */
            for (let t = 0; t < triCount; t++) {
                const base = t * 3;
                for (let k = 0; k < 3; k++) {
                    const idx = base + k;
                    const key = Math.round(pos.getX(idx) * q) + ',' +
                                Math.round(pos.getY(idx) * q) + ',' +
                                Math.round(pos.getZ(idx) * q);
                    const prev = vMap.get(key);
                    if (prev !== undefined) union(t, prev);
                    else vMap.set(key, t);
                }
            }
        }

        const colors = new Float32Array(vCount * 3);
        const uvs = new Float32Array(vCount * 2);
        const tmpCol = new THREE.Color();

        for (let t = 0; t < triCount; t++) {
            const i0 = t * 3, i1 = i0 + 1, i2 = i0 + 2;
            const x0 = pos.getX(i0), y0 = pos.getY(i0), z0 = pos.getZ(i0);
            const x1 = pos.getX(i1), y1 = pos.getY(i1), z1 = pos.getZ(i1);
            const x2 = pos.getX(i2), y2 = pos.getY(i2), z2 = pos.getZ(i2);

            let compSeed;
            if (useUnionFind) {
                compSeed = find(t);
            } else {
                const cx = Math.floor(((x0 + x1 + x2) / 3) / 36);
                const cy = Math.floor(((isZUp ? (y0 + y1 + y2) : (z0 + z1 + z2)) / 3) / 36);
                compSeed = Math.abs(cx * 73856093 ^ cy * 19349663);
            }
            const h = Math.sin(compSeed * 12.9898 + 4.1414) * 43758.5453;
            const r = h - Math.floor(h);
            const palIdx = Math.floor(r * paletteHex.length) % paletteHex.length;
            tmpCol.setHex(paletteHex[palIdx]);

            /* Face normal for clean box-projected meter-scale UVs (roofs mapped to blank unlit corner) */
            const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0;
            const vx = x2 - x0, vy = y2 - y0, vz = z2 - z0;
            const nx = uy * vz - uz * vy;
            const ny = uz * vx - ux * vz;
            const nz = ux * vy - uy * vx;
            const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
            const nLen = Math.hypot(nx, ny, nz) || 1;
            const upComp = isZUp ? az : ay;
            const isRoof = (upComp / nLen) > 0.58;
            const shadeVar = 0.88 + r * 0.20;
            const roofMult = isRoof ? 0.80 : 1.0;

            const verts = [[x0, y0, z0, i0], [x1, y1, z1, i1], [x2, y2, z2, i2]];
            for (let k = 0; k < 3; k++) {
                const [px, py, pz, vi] = verts[k];
                const hCoord = isZUp ? pz : py;
                const hRatio = Math.min(1, Math.max(0, (hCoord - minH) / spanH));
                const aoShade = shadeVar * roofMult * (0.74 + 0.26 * Math.pow(hRatio, 0.55));
                colors[vi * 3]     = Math.min(1, tmpCol.r * aoShade);
                colors[vi * 3 + 1] = Math.min(1, tmpCol.g * aoShade);
                colors[vi * 3 + 2] = Math.min(1, tmpCol.b * aoShade);

                if (isRoof) {
                    uvs[vi * 2] = 0.02;
                    uvs[vi * 2 + 1] = 0.02;
                } else if (isZUp) {
                    if (ax > ay) { uvs[vi * 2] = py / 30; uvs[vi * 2 + 1] = pz / 36; }
                    else         { uvs[vi * 2] = px / 30; uvs[vi * 2 + 1] = pz / 36; }
                } else {
                    if (ax > az) { uvs[vi * 2] = pz / 30; uvs[vi * 2 + 1] = py / 36; }
                    else         { uvs[vi * 2] = px / 30; uvs[vi * 2 + 1] = py / 36; }
                }
            }
        }

        geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
        return geo;
    }

    function mergeMeshesToSingleGeometry(meshes, rootMatrixInverse) {
        let totalVerts = 0;
        const prepared = [];
        const tmpMat = new THREE.Matrix4();
        const normMat = new THREE.Matrix3();
        const v = new THREE.Vector3();
        const n = new THREE.Vector3();

        for (let i = 0; i < meshes.length; i++) {
            const m = meshes[i];
            if (!m.geometry || !m.geometry.attributes || !m.geometry.attributes.position) continue;
            const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry;
            const cnt = g.attributes.position.count;
            if (cnt <= 0) continue;
            totalVerts += cnt;
            prepared.push({ mesh: m, geo: g, count: cnt });
        }
        if (prepared.length === 0 || totalVerts > 1800000) return null;

        const outPos = new Float32Array(totalVerts * 3);
        const outNorm = new Float32Array(totalVerts * 3);
        let offset = 0;

        for (let i = 0; i < prepared.length; i++) {
            const item = prepared[i];
            const pAttr = item.geo.attributes.position;
            let nAttr = item.geo.attributes.normal;
            if (!nAttr) {
                item.geo.computeVertexNormals();
                nAttr = item.geo.attributes.normal;
            }
            tmpMat.multiplyMatrices(rootMatrixInverse, item.mesh.matrixWorld);
            normMat.getNormalMatrix(tmpMat);

            for (let k = 0; k < item.count; k++) {
                v.set(pAttr.getX(k), pAttr.getY(k), pAttr.getZ(k)).applyMatrix4(tmpMat);
                const o = (offset + k) * 3;
                outPos[o] = v.x; outPos[o + 1] = v.y; outPos[o + 2] = v.z;
                if (nAttr) {
                    n.set(nAttr.getX(k), nAttr.getY(k), nAttr.getZ(k)).applyMatrix3(normMat).normalize();
                    outNorm[o] = n.x; outNorm[o + 1] = n.y; outNorm[o + 2] = n.z;
                } else {
                    outNorm[o + 1] = 1;
                }
            }
            offset += item.count;
        }

        const merged = new THREE.BufferGeometry();
        merged.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
        merged.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
        return merged;
    }

    function applyFbxThemeColors(pal) {
        if (!fbxLayerRefs.loaded) return;
        const bldgTint = pal.isLight ? 0xf6f9fd : 0xeef4fb;
        const emissivesDark = [0.42, 0.36, 0.28, 0.30];
        const emissivesLight = [0.06, 0.05, 0.04, 0.04];
        fbxLayerRefs.buildings.forEach((mat, idx) => {
            mat.color.setHex(bldgTint);
            mat.emissiveIntensity = pal.isLight ? (emissivesLight[idx] || 0.05) : (emissivesDark[idx] || 0.32);
            mat.roughness = pal.isLight ? 0.66 : 0.54;
            mat.metalness = pal.isLight ? 0.16 : 0.30;
        });
        fbxLayerRefs.terrain.forEach(mat => {
            mat.color.setHex(pal.isLight ? 0xc2d1df : 0x162231);
        });
        fbxLayerRefs.water.forEach(mat => {
            mat.color.setHex(pal.isLight ? 0x89b7df : 0x092442);
        });
        fbxLayerRefs.bridges.forEach(mat => {
            mat.color.setHex(pal.isLight ? 0x677e96 : 0x5d7794);
        });
        fbxLayerRefs.trees.forEach(mat => {
            mat.color.setHex(pal.isLight ? 0x4b8061 : 0x2c6148);
        });
    }

    function loadMumbaiFbxCity() {
        if (typeof THREE.FBXLoader !== 'function') return;
        const loader = new THREE.FBXLoader();
        loader.load('/models/mumbai-city.fbx', (fbxRoot) => {
            try {
                /* Detect Z-up exports (e.g., UpAxis = 2) before applying materials/rotation */
                fbxRoot.updateMatrixWorld(true);
                const preBox = new THREE.Box3().setFromObject(fbxRoot);
                const preSize = new THREE.Vector3();
                preBox.getSize(preSize);
                const isZUp = preSize.z < Math.min(preSize.x, preSize.y) * 0.45;
                const treeMeshes = [];

                const commercialMat = new THREE.MeshStandardMaterial({
                    color: 0xeef4fb, vertexColors: true,
                    emissive: 0xdbeafe, emissiveMap: winTex, emissiveIntensity: 0.42,
                    roughness: 0.52, metalness: 0.32
                });
                const residentialMat = new THREE.MeshStandardMaterial({
                    color: 0xeef4fb, vertexColors: true,
                    emissive: 0xf7d8a8, emissiveMap: winTex, emissiveIntensity: 0.36,
                    roughness: 0.64, metalness: 0.20
                });
                const publicMat = new THREE.MeshStandardMaterial({
                    color: 0xeef4fb, vertexColors: true,
                    emissive: 0xdbeafe, emissiveMap: winTex, emissiveIntensity: 0.28,
                    roughness: 0.58, metalness: 0.26
                });
                const otherMat = new THREE.MeshStandardMaterial({
                    color: 0xeef4fb, vertexColors: true,
                    emissive: 0xbae6fd, emissiveMap: winTex, emissiveIntensity: 0.30,
                    roughness: 0.60, metalness: 0.24
                });
                const terrainMat = new THREE.MeshStandardMaterial({
                    color: 0x162231, roughness: 0.92, metalness: 0.05
                });
                const waterMatFbx = new THREE.MeshStandardMaterial({
                    color: 0x092442, roughness: 0.24, metalness: 0.68
                });
                const bridgeMat = new THREE.MeshStandardMaterial({
                    color: 0x5d7794, roughness: 0.44, metalness: 0.52
                });
                const treeMat = new THREE.MeshStandardMaterial({
                    color: 0x2c6148, roughness: 0.88, metalness: 0.04
                });

                fbxLayerRefs.buildings = [commercialMat, residentialMat, publicMat, otherMat];
                fbxLayerRefs.terrain = [terrainMat];
                fbxLayerRefs.water = [waterMatFbx];
                fbxLayerRefs.bridges = [bridgeMat];
                fbxLayerRefs.trees = [treeMat];

                fbxRoot.traverse((child) => {
                    if (!child.isMesh) return;
                    const name = ((child.name || '') + ' ' + ((child.parent && child.parent.name) || '')).toUpperCase();
                    if (name.includes('COMMERCIAL')) {
                        child.geometry = colorizeAndBoxMapBuildingGeometry(child.geometry, ARCH_PALETTES.commercial, isZUp);
                        child.material = commercialMat;
                    } else if (name.includes('RESIDENTIAL')) {
                        child.geometry = colorizeAndBoxMapBuildingGeometry(child.geometry, ARCH_PALETTES.residential, isZUp);
                        child.material = residentialMat;
                    } else if (name.includes('PUBLIC')) {
                        child.geometry = colorizeAndBoxMapBuildingGeometry(child.geometry, ARCH_PALETTES.public, isZUp);
                        child.material = publicMat;
                    } else if (name.includes('BUILDINGS_OTHER') || name.includes('BUILDING')) {
                        child.geometry = colorizeAndBoxMapBuildingGeometry(child.geometry, ARCH_PALETTES.other, isZUp);
                        child.material = otherMat;
                    } else if (name.includes('BRIDGE')) {
                        child.material = bridgeMat;
                    } else if (name.includes('WATER')) {
                        child.material = waterMatFbx;
                    } else if (name.includes('TERRAIN')) {
                        child.material = terrainMat;
                    } else if (name.includes('TREE')) {
                        treeMeshes.push(child);
                        child.material = treeMat;
                    } else {
                        child.material = otherMat;
                    }
                });

                /* Collapse 1,700+ tree meshes into 1 draw call while preserving exact geometry */
                if (treeMeshes.length > 24) {
                    const invRoot = new THREE.Matrix4().copy(fbxRoot.matrixWorld).invert();
                    const mergedTreesGeo = mergeMeshesToSingleGeometry(treeMeshes, invRoot);
                    if (mergedTreesGeo) {
                        treeMeshes.forEach(tm => { tm.visible = false; });
                        const mergedTreesMesh = new THREE.Mesh(mergedTreesGeo, treeMat);
                        mergedTreesMesh.name = 'MERGED_TREES';
                        fbxRoot.add(mergedTreesMesh);
                    }
                }

                /* Wrap in orientation group to stand Z-up city models flat & upright on Y-up XZ ground */
                const orientGroup = new THREE.Group();
                orientGroup.add(fbxRoot);
                if (isZUp) {
                    orientGroup.rotation.x = -Math.PI / 2;
                }
                orientGroup.updateMatrixWorld(true);

                /* Center XZ, seat min.y at 0, and scale uniformly (zero distortion!) */
                const box = new THREE.Box3().setFromObject(orientGroup);
                const size = new THREE.Vector3();
                box.getSize(size);
                const maxSpan = Math.max(size.x, size.z) || 1;
                const uniformScale = 128 / maxSpan;
                orientGroup.scale.setScalar(uniformScale);
                orientGroup.updateMatrixWorld(true);

                const scaledBox = new THREE.Box3().setFromObject(orientGroup);
                const center = new THREE.Vector3();
                scaledBox.getCenter(center);
                orientGroup.position.set(-center.x, -scaledBox.min.y, -center.z);

                fbxCityPivot.add(orientGroup);
                fbxCityPivot.visible = true;
                fbxLayerRefs.loaded = true;

                /* Hide procedural placeholder skyline & keep soft ocean backdrop underneath */
                towersMesh.visible = false;
                crownsMesh.visible = false;
                beaconsMesh.visible = false;
                coastalGroup.visible = false;
                inlandGroup.visible = false;
                gridHelper.visible = false;
                waterPlane.position.y = -0.35;

                applyFbxThemeColors(getThreeThemePalette());
                if (rafId === null && !document.hidden && userSettings.smoke) {
                    lastTime = performance.now();
                    rafId = requestAnimationFrame(frame);
                }
            } catch (err) {
                console.warn('Mumbai FBX processing fallback to procedural skyline:', err);
            }
        }, undefined, (err) => {
            console.warn('Mumbai FBX load skipped; using procedural skyline:', err);
        });
    }
    loadMumbaiFbxCity();

    /* Pointer Parallax + Scroll Glide State */
    let targetPx = 0, targetPy = 0, smoothPx = 0, smoothPy = 0, smoothScroll = 0;
    window.addEventListener('pointermove', (e) => {
        targetPx = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
        targetPy = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
    }, { passive: true });

    function onResize() {
        const w = Math.max(1, window.innerWidth);
        const h = Math.max(1, window.innerHeight);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h, false);
    }
    window.addEventListener('resize', onResize);

    const curSky = new THREE.Color(initPal.sky);
    const tgtSky = new THREE.Color(initPal.sky);
    const curBldg = new THREE.Color(initPal.bldg);
    const tgtBldg = new THREE.Color(initPal.bldg);
    const curWater = new THREE.Color(initPal.water);
    const tgtWater = new THREE.Color(initPal.water);
    const curGrid = new THREE.Color(initPal.grid);
    const tgtGrid = new THREE.Color(initPal.grid);
    const curA = new THREE.Color(0x38bdf8);
    const tgtA = new THREE.Color(0x38bdf8);
    const curB = new THREE.Color(0xeab308);
    const tgtB = new THREE.Color(0xeab308);

    let lastPreset = '';
    let lastIsLight = initPal.isLight;
    let lastTime = performance.now();
    let elapsed = 0;
    let rafId = null;

    function applyCityPreset(city) {
        if (city === lastPreset) return;
        lastPreset = city;
        if (fbxLayerRefs.loaded) {
            coastalGroup.visible = false;
            inlandGroup.visible = false;
            return;
        }
        const isCoastal = (city === 'ALL' || city === 'Mumbai' || city === 'Chennai');
        coastalGroup.visible = isCoastal;
        inlandGroup.visible = !isCoastal;
        const scaleMap = {
            ALL: 1.0, Mumbai: 1.18, Chennai: 0.92,
            Delhi: 1.05, Bengaluru: 1.12, Pune: 0.88, Hyderabad: 1.02
        };
        applySkylineHeights(scaleMap[city] || 1.0);
    }

    function frame(now) {
        if (document.hidden || !userSettings.smoke) {
            rafId = null;
            return;
        }
        const dt = Math.min(0.05, (now - lastTime) / 1000);
        lastTime = now;
        elapsed += dt;

        /* Sync city preset */
        applyCityPreset(threeBgState.city || 'ALL');

        /* Smooth theme + AQI color interpolation */
        const pal = getThreeThemePalette();
        const aqiCols = getAqiAirflowColors(threeBgState.aqi);
        tgtSky.setHex(pal.sky);
        tgtBldg.setHex(pal.bldg);
        tgtWater.setHex(pal.water);
        tgtGrid.setHex(pal.grid);
        tgtA.setHex(aqiCols.a);
        tgtB.setHex(aqiCols.b);

        const lerpRate = Math.min(1, dt * 3.5);
        curSky.lerp(tgtSky, lerpRate);
        curBldg.lerp(tgtBldg, lerpRate);
        curWater.lerp(tgtWater, lerpRate);
        curGrid.lerp(tgtGrid, lerpRate);
        curA.lerp(tgtA, lerpRate);
        curB.lerp(tgtB, lerpRate);

        scene.background.copy(curSky);
        scene.fog.color.copy(curSky);
        const aqiHazeBoost = Math.min(0.004, Math.max(0, (threeBgState.aqi - 100) / 500) * 0.0032);
        scene.fog.density = (fbxLayerRefs.loaded ? (pal.fogDensity + 0.0022) : pal.fogDensity) + aqiHazeBoost;

        towerMat.color.copy(curBldg);
        towerMat.emissiveIntensity = pal.emissiveInt;
        crownMat.color.setHex(pal.isLight ? 0x7c93b0 : 0x162642);
        crownMat.emissive.copy(curA);
        crownMat.emissiveIntensity = pal.isLight ? 0.08 : 0.22;
        pylonMat.color.setHex(pal.isLight ? 0x647d9e : 0x1e3a5f);
        waterMat.color.copy(curWater);
        gridMats.forEach(m => { m.color.copy(curGrid); m.opacity = pal.gridOp; });
        bridgeDeckMat.color.copy(curA);
        cableMat.color.copy(curA);
        ringMatA.color.copy(curA);
        ringMatB.color.copy(curB);
        beaconMat.color.copy(curB);
        nodeMat.color.copy(curA);
        linkMat.color.copy(curA);
        ambientLight.intensity = pal.isLight ? 0.55 : 0.42;
        keyLight.intensity = pal.isLight ? 1.05 : 1.25;
        hemiLight.intensity = pal.isLight ? 1.05 : 0.85;
        if (fbxLayerRefs.loaded) {
            applyFbxThemeColors(pal);
            if (!prefersReducedMotion) {
                fbxCityPivot.rotation.y += dt * 0.032; /* Calm slow continuous rotation */
            }
        }

        const blendChanged = (pal.isLight !== lastIsLight);
        if (blendChanged) lastIsLight = pal.isLight;

        /* Animate 5 undulating translucent 3D airflow ribbons */
        for (let r = 0; r < ribbons.length; r++) {
            const rb = ribbons[r];
            rb.mat.color.copy(r % 2 === 0 ? curA : curB);
            if (blendChanged) {
                rb.mat.blending = pal.isLight ? THREE.NormalBlending : THREE.AdditiveBlending;
                rb.mat.needsUpdate = true;
            }
            rb.mat.opacity = pal.isLight ? 0.24 : (r % 2 === 0 ? 0.22 : 0.16);

            const posAttr = rb.geo.attributes.position;
            const arr = posAttr.array;
            for (let s = 0; s <= SEGMENTS; s++) {
                const t = s / SEGMENTS;
                const x = (t - 0.5) * 136;
                const waveY = rb.baseY + Math.sin(t * 5.2 + elapsed * 0.85 + rb.phase) * 2.2
                                       + Math.cos(t * 2.6 - elapsed * 0.45 + rb.phase) * 1.1;
                const waveZ = rb.baseZ + Math.cos(t * 3.8 + elapsed * 0.5 + rb.phase) * 2.8;
                const halfW = rb.width * (0.55 + Math.sin(t * Math.PI) * 0.45);
                const idx = s * 6;
                arr[idx] = x;     arr[idx + 1] = waveY + halfW; arr[idx + 2] = waveZ;
                arr[idx + 3] = x; arr[idx + 4] = waveY - halfW; arr[idx + 5] = waveZ + 0.6;
            }
            posAttr.needsUpdate = true;
        }

        /* Animate floating sensor nodes & faint telemetry connecting lines */
        const nArr = nodeGeo.attributes.position.array;
        for (let i = 0; i < NODE_COUNT; i++) {
            const b = nodeBase[i];
            nArr[i * 3] = b.x + Math.sin(elapsed * 0.3 + b.phase) * 1.8;
            nArr[i * 3 + 1] = b.y + Math.cos(elapsed * b.speed + b.phase) * 1.4;
            nArr[i * 3 + 2] = b.z + Math.sin(elapsed * 0.25 + b.phase) * 1.5;
        }
        nodeGeo.attributes.position.needsUpdate = true;
        if (blendChanged) {
            nodeMat.blending = pal.isLight ? THREE.NormalBlending : THREE.AdditiveBlending;
            nodeMat.needsUpdate = true;
        }

        let linkIdx = 0;
        const maxDistSq = 18 * 18;
        for (let i = 0; i < NODE_COUNT && linkIdx < MAX_LINKS; i++) {
            const ix = nArr[i * 3], iy = nArr[i * 3 + 1], iz = nArr[i * 3 + 2];
            for (let j = i + 1; j < NODE_COUNT && linkIdx < MAX_LINKS; j++) {
                const dx = ix - nArr[j * 3];
                const dy = iy - nArr[j * 3 + 1];
                const dz = iz - nArr[j * 3 + 2];
                if (dx * dx + dy * dy + dz * dz < maxDistSq) {
                    const o = linkIdx * 6;
                    linkPos[o] = ix; linkPos[o + 1] = iy; linkPos[o + 2] = iz;
                    linkPos[o + 3] = nArr[j * 3]; linkPos[o + 4] = nArr[j * 3 + 1]; linkPos[o + 5] = nArr[j * 3 + 2];
                    linkIdx++;
                }
            }
        }
        linkGeo.setDrawRange(0, linkIdx * 2);
        linkGeo.attributes.position.needsUpdate = true;

        /* Interactive camera parallax (mouse) + forward glide (scroll) */
        const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
        const scrollNorm = Math.min(1, Math.max(0, window.scrollY / maxScroll));
        smoothPx += (targetPx - smoothPx) * Math.min(1, dt * (prefersReducedMotion ? 1.5 : 3.2));
        smoothPy += (targetPy - smoothPy) * Math.min(1, dt * (prefersReducedMotion ? 1.5 : 3.2));
        smoothScroll += (scrollNorm - smoothScroll) * Math.min(1, dt * 3.8);

        const pAmp = prefersReducedMotion ? 0.25 : 1.0;
        if (fbxLayerRefs.loaded) {
            camera.position.x = smoothPx * 4.2 * pAmp + (prefersReducedMotion ? 0 : Math.sin(elapsed * 0.12) * 1.1);
            camera.position.y = 28.0 - smoothScroll * 5.0 - smoothPy * 2.0 * pAmp;
            camera.position.z = 76.0 - smoothScroll * 16.0;
            camera.lookAt(smoothPx * 1.5 * pAmp, 2.0 - smoothScroll * 1.4 - smoothPy * 0.6 * pAmp, -4);
        } else {
            camera.position.x = smoothPx * 5.2 * pAmp + (prefersReducedMotion ? 0 : Math.sin(elapsed * 0.14) * 1.4);
            camera.position.y = 17.5 - smoothScroll * 5.5 - smoothPy * 2.1 * pAmp;
            camera.position.z = 62.0 - smoothScroll * 26.0;
            camera.lookAt(smoothPx * 1.8 * pAmp, 6.2 - smoothScroll * 2.5 - smoothPy * 0.8 * pAmp, -12);
        }

        renderer.render(scene, camera);
        rafId = requestAnimationFrame(frame);
    }

    const resumeThree = () => {
        if (!document.hidden && userSettings.smoke && rafId === null) {
            lastTime = performance.now();
            rafId = requestAnimationFrame(frame);
        }
    };
    smokeResumers.push(resumeThree);
    document.addEventListener('visibilitychange', resumeThree);
    if (userSettings.smoke) {
        rafId = requestAnimationFrame(frame);
    }
    return true;
}

/* ---------------- SUBTLE INTERACTIVE ATMOSPHERIC DUST-PARTICLE CURSOR ---------------- */
function initDustCursor() {
    const canvas = document.getElementById('dustCursorCanvas');
    if (!canvas) return;
    if (window.matchMedia && (
        window.matchMedia('(pointer: coarse)').matches ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    function resize() {
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
        canvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    resize();
    window.addEventListener('resize', resize);

    const MAX_PARTICLES = 54;
    const particles = [];
    let pointerX = -999, pointerY = -999;
    let cursorX = -999, cursorY = -999;
    let lastSpawnX = -999, lastSpawnY = -999;
    let pointerActive = false;
    let rafId = null;
    let lastTime = performance.now();

    function spawnDust(x, y, vx, vy, burst = false) {
        if (particles.length >= MAX_PARTICLES) particles.shift();
        const life = burst ? (1.0 + Math.random() * 0.7) : (1.3 + Math.random() * 0.95);
        const angle = Math.random() * Math.PI * 2;
        const spread = burst ? (16 + Math.random() * 28) : (5 + Math.random() * 12);
        particles.push({
            x: x + (Math.random() - 0.5) * 9,
            y: y + (Math.random() - 0.5) * 9,
            vx: vx * 0.18 + Math.cos(angle) * spread,
            vy: vy * 0.16 + Math.sin(angle) * spread - (4 + Math.random() * 7),
            r: burst ? (1.5 + Math.random() * 2.2) : (1.6 + Math.random() * 2.4),
            alpha: burst ? (0.36 + Math.random() * 0.24) : (0.30 + Math.random() * 0.28),
            age: 0,
            life,
            driftPhase: Math.random() * Math.PI * 2,
            driftFreq: 1.4 + Math.random() * 1.8,
            warm: Math.random() > 0.48
        });
    }

    let colorPickIdx = 0;
    function getDustRgb() {
        const pal = getSelectedSmokePalette();
        const chosen = pal[(colorPickIdx++) % pal.length];
        const next = pal[(colorPickIdx) % pal.length];
        const isLight = isLightSurface();
        if (isLight) {
            return { cool: chosen.textRgb, warm: next.textRgb, glow: 'rgba(' + chosen.textRgb + ', 0.34)', core: 'rgba(' + chosen.textRgb + ', 0.62)' };
        }
        return { cool: chosen.textRgb, warm: next.textRgb, glow: 'rgba(' + chosen.textRgb + ', 0.42)', core: 'rgba(240, 248, 255, 0.72)' };
    }

    function startLoop() {
        if (rafId === null && !document.hidden && userSettings.dustTrail !== false) {
            lastTime = performance.now();
            rafId = requestAnimationFrame(step);
        }
    }

    window.addEventListener('pointermove', (e) => {
        if (e.pointerType === 'touch' || userSettings.dustTrail === false) return;
        const nx = e.clientX;
        const ny = e.clientY;
        const vx = pointerActive ? (nx - pointerX) : 0;
        const vy = pointerActive ? (ny - pointerY) : 0;
        pointerX = nx;
        pointerY = ny;
        if (!pointerActive) {
            cursorX = nx;
            cursorY = ny;
            lastSpawnX = nx;
            lastSpawnY = ny;
            pointerActive = true;
        }
        const dist = Math.hypot(nx - lastSpawnX, ny - lastSpawnY);
        const speed = Math.hypot(vx, vy);
        if (dist >= 11) {
            spawnDust(nx, ny, vx, vy, false);
            lastSpawnX = nx;
            lastSpawnY = ny;
        }
        if (speed > 28) {
            const count = speed > 52 ? 3 : 2;
            for (let i = 0; i < count; i++) spawnDust(nx, ny, vx * 0.6, vy * 0.6, true);
        }
        startLoop();
    }, { passive: true });

    window.addEventListener('pointerleave', () => {
        pointerActive = false;
    });

    function step(now) {
        if (document.hidden || userSettings.dustTrail === false) {
            ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
            rafId = null;
            return;
        }
        const dt = Math.min(0.05, (now - lastTime) / 1000);
        lastTime = now;
        const w = window.innerWidth;
        const h = window.innerHeight;
        ctx.clearRect(0, 0, w, h);

        const pal = getDustRgb();

        if (pointerActive) {
            cursorX += (pointerX - cursorX) * Math.min(1, dt * 14);
            cursorY += (pointerY - cursorY) * Math.min(1, dt * 14);
            const g = ctx.createRadialGradient(cursorX, cursorY, 0.6, cursorX, cursorY, 18);
            g.addColorStop(0, pal.glow);
            g.addColorStop(0.42, pal.glow.replace('0.44', '0.13').replace('0.42', '0.12'));
            g.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(cursorX, cursorY, 18, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = pal.core;
            ctx.beginPath();
            ctx.arc(cursorX, cursorY, 2.1, 0, Math.PI * 2);
            ctx.fill();
        }

        for (let i = particles.length - 1; i >= 0; i--) {
            const p = particles[i];
            p.age += dt;
            if (p.age >= p.life) {
                particles.splice(i, 1);
                continue;
            }
            const t = p.age / p.life;
            const driftX = Math.sin(p.age * p.driftFreq + p.driftPhase) * 8;
            p.vx *= Math.pow(0.28, dt);
            p.vy *= Math.pow(0.32, dt);
            p.x += (p.vx + driftX) * dt;
            p.y += p.vy * dt;

            const fadeIn = Math.min(1, t / 0.16);
            const fadeOut = Math.pow(1 - t, 1.45);
            const op = p.alpha * fadeIn * fadeOut;
            const rad = p.r * (1 + t * 0.45);
            const rgb = p.warm ? pal.warm : pal.cool;

            const pg = ctx.createRadialGradient(p.x, p.y, 0.25, p.x, p.y, rad * 2.8);
            pg.addColorStop(0, `rgba(${rgb}, ${Math.min(1, op * 1.15).toFixed(3)})`);
            pg.addColorStop(0.42, `rgba(${rgb}, ${(op * 0.42).toFixed(3)})`);
            pg.addColorStop(1, `rgba(${rgb}, 0)`);
            ctx.fillStyle = pg;
            ctx.beginPath();
            ctx.arc(p.x, p.y, rad * 2.8, 0, Math.PI * 2);
            ctx.fill();
        }

        const cursorSettled = !pointerActive || (Math.hypot(pointerX - cursorX, pointerY - cursorY) < 0.4);
        if (particles.length > 0 || !cursorSettled) {
            rafId = requestAnimationFrame(step);
        } else {
            rafId = null;
        }
    }

    const resumeDust = () => {
        if (document.hidden || userSettings.dustTrail === false) {
            ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
            return;
        }
        if (pointerActive || particles.length > 0) startLoop();
    };
    dustTrailResumers.push(resumeDust);
    document.addEventListener('visibilitychange', resumeDust);
}

/* ---------------- MULTI-COLOR WEBGL2 FLUID SMOKE TRACKER OVERLAY ---------------- */
function initSmokeTrail() {
    const canvas = document.getElementById('smokeTrailCanvas');
    if (!canvas) return;
    if (window.matchMedia && (
        window.matchMedia('(pointer: coarse)').matches ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )) return;

    function sizeCanvas() {
        canvas.width = Math.max(1, window.innerWidth);
        canvas.height = Math.max(1, window.innerHeight);
    }
    sizeCanvas();
    window.addEventListener('resize', sizeCanvas);

    let ok = false;
    try { ok = startWebGLSmokeTrail(canvas); } catch (_) { ok = false; }
    if (!ok) start2DSmokeTrailFallback(canvas);
}

function startWebGLSmokeTrail(canvas) {
    const gl = canvas.getContext('webgl2', {
        alpha: true, premultipliedAlpha: true, depth: false, stencil: false, antialias: false, preserveDrawingBuffer: false
    });
    if (!gl) return false;
    const extFloat = gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float');
    if (!extFloat) return false;
    gl.getExtension('OES_texture_float_linear');

    const baseVS = `
        precision highp float;
        attribute vec2 aPosition;
        varying vec2 vUv; varying vec2 vL; varying vec2 vR; varying vec2 vT; varying vec2 vB;
        uniform vec2 texelSize;
        void main () {
            vUv = aPosition * 0.5 + 0.5;
            vL = vUv - vec2(texelSize.x, 0.0);
            vR = vUv + vec2(texelSize.x, 0.0);
            vT = vUv + vec2(0.0, texelSize.y);
            vB = vUv - vec2(0.0, texelSize.y);
            gl_Position = vec4(aPosition, 0.0, 1.0);
        }
    `;
    const splatFS = `
        precision highp float;
        varying vec2 vUv;
        uniform sampler2D uTarget;
        uniform float aspectRatio;
        uniform vec3 color;
        uniform vec2 point;
        uniform float radius;
        void main () {
            vec2 p = vUv - point;
            p.x *= aspectRatio;
            vec3 splat = exp(-dot(p, p) / radius) * color;
            vec3 base = texture2D(uTarget, vUv).xyz;
            gl_FragColor = vec4(base + splat, 1.0);
        }
    `;
    const advectionFS = `
        precision highp float;
        varying vec2 vUv;
        uniform sampler2D uVelocity;
        uniform sampler2D uSource;
        uniform vec2 texelSize;
        uniform float dt;
        uniform float dissipation;
        void main () {
            vec2 coord = vUv - dt * texture2D(uVelocity, vUv).xy * texelSize;
            vec4 result = texture2D(uSource, coord);
            gl_FragColor = result / (1.0 + dissipation * dt);
        }
    `;
    const curlFS = `
        precision mediump float;
        varying vec2 vL; varying vec2 vR; varying vec2 vT; varying vec2 vB;
        uniform sampler2D uVelocity;
        void main () {
            float L = texture2D(uVelocity, vL).y;
            float R = texture2D(uVelocity, vR).y;
            float T = texture2D(uVelocity, vT).x;
            float B = texture2D(uVelocity, vB).x;
            gl_FragColor = vec4(0.5 * (R - L - T + B), 0.0, 0.0, 1.0);
        }
    `;
    const vorticityFS = `
        precision highp float;
        varying vec2 vUv; varying vec2 vL; varying vec2 vR; varying vec2 vT; varying vec2 vB;
        uniform sampler2D uVelocity;
        uniform sampler2D uCurl;
        uniform float curl;
        uniform float dt;
        void main () {
            float L = texture2D(uCurl, vL).x;
            float R = texture2D(uCurl, vR).x;
            float T = texture2D(uCurl, vT).x;
            float B = texture2D(uCurl, vB).x;
            float C = texture2D(uCurl, vUv).x;
            vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
            force /= length(force) + 0.0001;
            force *= curl * C;
            force.y *= -1.0;
            vec2 vel = texture2D(uVelocity, vUv).xy + force * dt;
            gl_FragColor = vec4(clamp(vel, -1000.0, 1000.0), 0.0, 1.0);
        }
    `;
    const divergenceFS = `
        precision mediump float;
        varying vec2 vUv; varying vec2 vL; varying vec2 vR; varying vec2 vT; varying vec2 vB;
        uniform sampler2D uVelocity;
        void main () {
            float L = texture2D(uVelocity, vL).x;
            float R = texture2D(uVelocity, vR).x;
            float T = texture2D(uVelocity, vT).y;
            float B = texture2D(uVelocity, vB).y;
            vec2 C = texture2D(uVelocity, vUv).xy;
            if (vL.x < 0.0) L = -C.x;
            if (vR.x > 1.0) R = -C.x;
            if (vT.y > 1.0) T = -C.y;
            if (vB.y < 0.0) B = -C.y;
            gl_FragColor = vec4(0.5 * (R - L + T - B), 0.0, 0.0, 1.0);
        }
    `;
    const clearFS = `
        precision mediump float;
        varying vec2 vUv;
        uniform sampler2D uTexture;
        uniform float value;
        void main () { gl_FragColor = value * texture2D(uTexture, vUv); }
    `;
    const pressureFS = `
        precision mediump float;
        varying vec2 vUv; varying vec2 vL; varying vec2 vR; varying vec2 vT; varying vec2 vB;
        uniform sampler2D uPressure;
        uniform sampler2D uDivergence;
        void main () {
            float L = texture2D(uPressure, vL).x;
            float R = texture2D(uPressure, vR).x;
            float T = texture2D(uPressure, vT).x;
            float B = texture2D(uPressure, vB).x;
            float div = texture2D(uDivergence, vUv).x;
            gl_FragColor = vec4((L + R + B + T - div) * 0.25, 0.0, 0.0, 1.0);
        }
    `;
    const gradSubFS = `
        precision mediump float;
        varying vec2 vUv; varying vec2 vL; varying vec2 vR; varying vec2 vT; varying vec2 vB;
        uniform sampler2D uPressure;
        uniform sampler2D uVelocity;
        void main () {
            float L = texture2D(uPressure, vL).x;
            float R = texture2D(uPressure, vR).x;
            float T = texture2D(uPressure, vT).x;
            float B = texture2D(uPressure, vB).x;
            vec2 vel = texture2D(uVelocity, vUv).xy - vec2(R - L, T - B);
            gl_FragColor = vec4(vel, 0.0, 1.0);
        }
    `;
    const displayFS = `
        precision highp float;
        varying vec2 vUv;
        uniform sampler2D uTexture;
        uniform float uOpacity;
        void main () {
            vec3 c = max(texture2D(uTexture, vUv).rgb, vec3(0.0));
            float density = max(c.r, max(c.g, c.b));
            float alpha = clamp(pow(density, 0.90) * uOpacity, 0.0, 0.50);
            vec3 normCol = density > 0.001 ? clamp(c / max(1.0, density * 0.95), 0.0, 1.0) : vec3(0.0);
            gl_FragColor = vec4(normCol * alpha, alpha);
        }
    `;

    function compile(type, src) {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
    }
    function createProg(fsSrc) {
        const vs = compile(gl.VERTEX_SHADER, baseVS);
        const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
        if (!vs || !fs) return null;
        const p = gl.createProgram();
        gl.attachShader(p, vs); gl.attachShader(p, fs);
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return null;
        const uniforms = {};
        const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
        for (let i = 0; i < n; i++) {
            const info = gl.getActiveUniform(p, i);
            uniforms[info.name] = gl.getUniformLocation(p, info.name);
        }
        return { program: p, uniforms };
    }

    const progs = {
        splat: createProg(splatFS),
        advect: createProg(advectionFS),
        curl: createProg(curlFS),
        vorticity: createProg(vorticityFS),
        divergence: createProg(divergenceFS),
        clear: createProg(clearFS),
        pressure: createProg(pressureFS),
        gradSub: createProg(gradSubFS),
        display: createProg(displayFS)
    };
    if (Object.values(progs).some(p => !p)) return false;

    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, -1, 1, 1, 1, 1, -1]), gl.STATIC_DRAW);
    const ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(0);

    function createFBO(w, h, filter) {
        gl.activeTexture(gl.TEXTURE0);
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
        gl.viewport(0, 0, w, h);
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        return {
            texture: tex, fbo, width: w, height: h, texelSizeX: 1 / w, texelSizeY: 1 / h,
            attach(id) { gl.activeTexture(gl.TEXTURE0 + id); gl.bindTexture(gl.TEXTURE_2D, tex); return id; }
        };
    }
    function createDoubleFBO(w, h, filter) {
        const a = createFBO(w, h, filter), b = createFBO(w, h, filter);
        if (!a || !b) return null;
        return {
            width: w, height: h, texelSizeX: a.texelSizeX, texelSizeY: a.texelSizeY,
            read: a, write: b,
            swap() { const t = this.read; this.read = this.write; this.write = t; }
        };
    }

    const aspect = Math.max(1, canvas.width / Math.max(1, canvas.height));
    const simW = Math.round(96 * aspect), simH = 96;
    const dyeW = Math.round(320 * aspect), dyeH = 320;
    const dye = createDoubleFBO(dyeW, dyeH, gl.LINEAR);
    const velocity = createDoubleFBO(simW, simH, gl.LINEAR);
    const divergence = createFBO(simW, simH, gl.NEAREST);
    const curl = createFBO(simW, simH, gl.NEAREST);
    const pressure = createDoubleFBO(simW, simH, gl.NEAREST);
    if (!dye || !velocity || !divergence || !curl || !pressure) return false;

    function blit(target) {
        if (!target) {
            gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        } else {
            gl.viewport(0, 0, target.width, target.height);
            gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
        }
        gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
    }

    let colorPhase = 0;
    function nextSmokeRgb(stepAmt = 0.08) {
        const pal = getSelectedSmokePalette();
        if (pal.length === 1) return pal[0].rgb;
        colorPhase = (colorPhase + stepAmt) % pal.length;
        const i0 = Math.floor(colorPhase);
        const i1 = (i0 + 1) % pal.length;
        const f = colorPhase - i0;
        const a = pal[i0].rgb, b = pal[i1].rgb;
        return [
            a[0] + (b[0] - a[0]) * f,
            a[1] + (b[1] - a[1]) * f,
            a[2] + (b[2] - a[2]) * f
        ];
    }

    function splat(x, y, dx, dy, intensity) {
        const ratio = canvas.width / Math.max(1, canvas.height);
        const rgb = nextSmokeRgb(0.11);
        gl.useProgram(progs.splat.program);
        gl.uniform1i(progs.splat.uniforms.uTarget, velocity.read.attach(0));
        gl.uniform1f(progs.splat.uniforms.aspectRatio, ratio);
        gl.uniform2f(progs.splat.uniforms.point, x, y);
        gl.uniform3f(progs.splat.uniforms.color, dx, dy, 0.0);
        gl.uniform1f(progs.splat.uniforms.radius, 0.0042);
        blit(velocity.write); velocity.swap();

        gl.uniform1i(progs.splat.uniforms.uTarget, dye.read.attach(0));
        gl.uniform3f(progs.splat.uniforms.color, rgb[0] * intensity, rgb[1] * intensity, rgb[2] * intensity);
        gl.uniform1f(progs.splat.uniforms.radius, 0.0068);
        blit(dye.write); dye.swap();
    }

    /* Seed gentle multi-color mist plumes on load */
    for (let i = 0; i < 4; i++) {
        const ang = (i / 4) * Math.PI * 2;
        splat(0.2 + Math.random() * 0.6, 0.25 + Math.random() * 0.5,
              Math.cos(ang) * 210, Math.sin(ang) * 210, 0.42);
    }

    const pointer = { x: 0.5, y: 0.5, dx: 0, dy: 0, moved: false, hasPos: false, lastMoveTime: performance.now() };
    window.addEventListener('pointermove', (e) => {
        if (e.pointerType === 'touch' || userSettings.smokeTrail === false) return;
        const nx = e.clientX / Math.max(1, window.innerWidth);
        const ny = 1.0 - e.clientY / Math.max(1, window.innerHeight);
        if (!pointer.hasPos) { pointer.x = nx; pointer.y = ny; pointer.hasPos = true; return; }
        pointer.dx = (nx - pointer.x) * 4200;
        pointer.dy = (ny - pointer.y) * 4200;
        pointer.x = nx; pointer.y = ny;
        pointer.moved = true;
        pointer.lastMoveTime = performance.now();
    }, { passive: true });

    let lastTime = performance.now(), ambientTimer = 0, rafId = null;
    function frame(now) {
        if (document.hidden || userSettings.smokeTrail === false) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
            rafId = null;
            return;
        }
        const dt = Math.min((now - lastTime) / 1000, 0.0166);
        lastTime = now;

        if (pointer.moved) {
            pointer.moved = false;
            splat(pointer.x, pointer.y, pointer.dx, pointer.dy, 0.56);
        }

        ambientTimer += dt;
        if (ambientTimer > 2.8 && now - pointer.lastMoveTime > 1800) {
            ambientTimer = 0;
            const ang = Math.random() * Math.PI * 2;
            splat(0.18 + Math.random() * 0.64, 0.22 + Math.random() * 0.56,
                  Math.cos(ang) * 165, Math.sin(ang) * 165, 0.34);
        }

        gl.useProgram(progs.curl.program);
        gl.uniform2f(progs.curl.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
        gl.uniform1i(progs.curl.uniforms.uVelocity, velocity.read.attach(0));
        blit(curl);

        gl.useProgram(progs.vorticity.program);
        gl.uniform2f(progs.vorticity.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
        gl.uniform1i(progs.vorticity.uniforms.uVelocity, velocity.read.attach(0));
        gl.uniform1i(progs.vorticity.uniforms.uCurl, curl.attach(1));
        gl.uniform1f(progs.vorticity.uniforms.curl, 22.0);
        gl.uniform1f(progs.vorticity.uniforms.dt, dt);
        blit(velocity.write); velocity.swap();

        gl.useProgram(progs.divergence.program);
        gl.uniform2f(progs.divergence.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
        gl.uniform1i(progs.divergence.uniforms.uVelocity, velocity.read.attach(0));
        blit(divergence);

        gl.useProgram(progs.clear.program);
        gl.uniform1i(progs.clear.uniforms.uTexture, pressure.read.attach(0));
        gl.uniform1f(progs.clear.uniforms.value, 0.8);
        blit(pressure.write); pressure.swap();

        gl.useProgram(progs.pressure.program);
        gl.uniform2f(progs.pressure.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
        gl.uniform1i(progs.pressure.uniforms.uDivergence, divergence.attach(0));
        for (let i = 0; i < 12; i++) {
            gl.uniform1i(progs.pressure.uniforms.uPressure, pressure.read.attach(1));
            blit(pressure.write); pressure.swap();
        }

        gl.useProgram(progs.gradSub.program);
        gl.uniform2f(progs.gradSub.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
        gl.uniform1i(progs.gradSub.uniforms.uPressure, pressure.read.attach(0));
        gl.uniform1i(progs.gradSub.uniforms.uVelocity, velocity.read.attach(1));
        blit(velocity.write); velocity.swap();

        gl.useProgram(progs.advect.program);
        gl.uniform2f(progs.advect.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
        gl.uniform1i(progs.advect.uniforms.uVelocity, velocity.read.attach(0));
        gl.uniform1i(progs.advect.uniforms.uSource, velocity.read.attach(0));
        gl.uniform1f(progs.advect.uniforms.dt, dt);
        gl.uniform1f(progs.advect.uniforms.dissipation, 0.45);
        blit(velocity.write); velocity.swap();

        gl.uniform1i(progs.advect.uniforms.uVelocity, velocity.read.attach(0));
        gl.uniform1i(progs.advect.uniforms.uSource, dye.read.attach(1));
        gl.uniform1f(progs.advect.uniforms.dissipation, 0.62);
        blit(dye.write); dye.swap();

        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(progs.display.program);
        gl.uniform1i(progs.display.uniforms.uTexture, dye.read.attach(0));
        gl.uniform1f(progs.display.uniforms.uOpacity, isLightSurface() ? 0.42 : 0.62);
        blit(null);

        rafId = requestAnimationFrame(frame);
    }

    const resumeTrail = () => {
        if (!document.hidden && userSettings.smokeTrail !== false && rafId === null) {
            lastTime = performance.now();
            rafId = requestAnimationFrame(frame);
        }
    };
    smokeTrailResumers.push(resumeTrail);
    document.addEventListener('visibilitychange', resumeTrail);
    if (userSettings.smokeTrail !== false) {
        rafId = requestAnimationFrame(frame);
    }
    return true;
}

function start2DSmokeTrailFallback(canvas) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const puffs = [];
    let lastX = null, lastY = null, rafId = null, idx = 0;

    window.addEventListener('pointermove', (e) => {
        if (e.pointerType === 'touch' || userSettings.smokeTrail === false) return;
        const pal = getSelectedSmokePalette();
        const chosen = pal[(idx++) % pal.length];
        const vx = lastX !== null ? (e.clientX - lastX) * 0.2 : 0;
        const vy = lastY !== null ? (e.clientY - lastY) * 0.2 : 0;
        lastX = e.clientX; lastY = e.clientY;
        puffs.push({ x: e.clientX, y: e.clientY, vx, vy, r: 46, alpha: 0.22, rgb: chosen.textRgb });
        if (puffs.length > 60) puffs.shift();
        if (rafId === null && !document.hidden) rafId = requestAnimationFrame(loop);
    }, { passive: true });

    function loop() {
        if (document.hidden || userSettings.smokeTrail === false) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            rafId = null;
            return;
        }
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        for (let i = puffs.length - 1; i >= 0; i--) {
            const p = puffs[i];
            p.x += p.vx; p.y += p.vy;
            p.vx *= 0.96; p.vy *= 0.96;
            p.r += 1.3; p.alpha *= 0.965;
            if (p.alpha < 0.006) { puffs.splice(i, 1); continue; }
            const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
            g.addColorStop(0, 'rgba(' + p.rgb + ', ' + p.alpha.toFixed(3) + ')');
            g.addColorStop(1, 'rgba(' + p.rgb + ', 0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
            ctx.fill();
        }
        if (puffs.length > 0) rafId = requestAnimationFrame(loop);
        else rafId = null;
    }
    const resume2D = () => {
        if (!document.hidden && userSettings.smokeTrail !== false && rafId === null && puffs.length > 0) {
            rafId = requestAnimationFrame(loop);
        }
    };
    smokeTrailResumers.push(resume2D);
    document.addEventListener('visibilitychange', resume2D);
}

function start2DSmokeFallback(canvas) {
    const ctx = canvas.getContext('2d');
    const puffs = [];
    let lastX = null, lastY = null, rafId = null;

    window.addEventListener('pointermove', (e) => {
        if (!userSettings.smoke) return;
        const vx = lastX !== null ? (e.clientX - lastX) * 0.2 : 0;
        const vy = lastY !== null ? (e.clientY - lastY) * 0.2 : 0;
        lastX = e.clientX; lastY = e.clientY;
        puffs.push({ x: e.clientX, y: e.clientY, vx, vy, r: 52, alpha: 0.14 });
        if (puffs.length > 70) puffs.shift();
    }, { passive: true });

    function loop() {
        if (document.hidden || !userSettings.smoke) {
            rafId = null;
            return;
        }
        const pal = getActiveBackdropColors();
        ctx.fillStyle = pal.bgHex;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        for (let i = puffs.length - 1; i >= 0; i--) {
            const p = puffs[i];
            p.x += p.vx; p.y += p.vy;
            p.vx *= 0.96; p.vy *= 0.96;
            p.r += 1.4; p.alpha *= 0.97;
            if (p.alpha < 0.005) { puffs.splice(i, 1); continue; }
            const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
            g.addColorStop(0, `${pal.wispRgba}${p.alpha})`);
            g.addColorStop(0.55, `${pal.coreRgba}${p.alpha * 0.65})`);
            g.addColorStop(1, `${pal.coreRgba}0)`);
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
            ctx.fill();
        }
        rafId = requestAnimationFrame(loop);
    }
    const resume2D = () => {
        if (!document.hidden && userSettings.smoke && rafId === null) {
            rafId = requestAnimationFrame(loop);
        }
    };
    smokeResumers.push(resume2D);
    document.addEventListener('visibilitychange', resume2D);
    if (userSettings.smoke) {
        rafId = requestAnimationFrame(loop);
    }
}

/* ---------------- LIGHTWEIGHT 3D CITY & ATMOSPHERIC CINEMATIC SHOWCASE ---------------- */
const CITY_LANDMARKS = {
    ALL:       { flag: '🇮🇳', subtitle: 'National Grid • 6 Cities Skyline', zoom: 1.00, mode: 'india' },
    Mumbai:    { flag: '🌊', subtitle: 'Bandra-Worli Sea Link & Arabian Coast', zoom: 1.38, mode: 'mumbai' },
    Delhi:     { flag: '🏛️', subtitle: 'India Gate Arch & Yamuna Basin', zoom: 1.42, mode: 'delhi' },
    Bengaluru: { flag: '🌳', subtitle: 'Vidhana Soudha & Tech Park Towers', zoom: 1.38, mode: 'bengaluru' },
    Pune:      { flag: '⛰️', subtitle: 'Sahyadri Hills & IT Corridor', zoom: 1.38, mode: 'pune' },
    Chennai:   { flag: '⚓', subtitle: 'Marina Coast & Harbor Skyline', zoom: 1.38, mode: 'chennai' },
    Hyderabad: { flag: '🕌', subtitle: 'Charminar Arches & HITEC Cyber Hub', zoom: 1.40, mode: 'hyderabad' }
};

const showcaseState = {
    city: 'ALL',
    place: null,
    aqi: 120,
    category: 'Moderate',
    zoom: 1.0,
    targetZoom: 1.0,
    yaw: 0,
    rafId: null,
    particles: Array.from({ length: 55 }, (_, i) => ({
        x: ((i * 73) % 100) / 100,
        y: ((i * 41) % 100) / 100,
        speed: 0.04 + ((i * 19) % 10) * 0.008,
        size: 1.2 + ((i * 7) % 3) * 0.8
    }))
};

function updateCity3DShowcase(city, place, aqi, category) {
    const nextCity = city || 'ALL';
    const nextPlace = place || null;
    const meta = CITY_LANDMARKS[nextCity] || CITY_LANDMARKS.ALL;
    const prevKey = `${showcaseState.city}|${showcaseState.place || ''}`;
    const nextKey = `${nextCity}|${nextPlace || ''}`;

    showcaseState.city = nextCity;
    showcaseState.place = nextPlace;
    if (aqi != null && !isNaN(Number(aqi))) showcaseState.aqi = Number(aqi);
    if (category) showcaseState.category = category;
    setThreeBackdropState(nextCity, showcaseState.aqi);
    showcaseState.targetZoom = nextPlace ? Math.min(1.72, meta.zoom + 0.24) : meta.zoom;

    if (prevKey !== nextKey) {
        showcaseState.zoom = Math.max(0.86, showcaseState.targetZoom - 0.34);
    }

    const titleEl = document.getElementById('showcasePlaceLabel');
    const badgeEl = document.getElementById('showcaseAqiBadge');
    const hintEl = document.getElementById('showcaseLandmarkHint');
    const camEl = document.getElementById('showcaseCameraStatus');

    if (titleEl) {
        titleEl.textContent = nextPlace
            ? `${meta.flag} ${nextCity} • ${nextPlace}`
            : (nextCity === 'ALL' ? `${meta.flag} India Overview • 6 Cities` : `${meta.flag} ${nextCity} Cityscape`);
    }
    if (hintEl) hintEl.textContent = meta.subtitle;
    if (camEl) camEl.textContent = nextPlace ? `Camera: Focused (${showcaseState.targetZoom.toFixed(2)}x)` : `Camera: ${nextCity === 'ALL' ? 'Wide Overview' : 'City Zoom'} (${showcaseState.targetZoom.toFixed(2)}x)`;
    if (badgeEl) {
        const val = Math.round(showcaseState.aqi);
        badgeEl.textContent = val >= 0 ? `AQI ${val} • ${showcaseState.category}` : 'No Sensor Signal';
        badgeEl.className = `badge ${categoryClass(showcaseState.category)}`;
    }
}

function initCity3DShowcase() {
    const canvas = document.getElementById('city3dCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    function resize() {
        const rect = canvas.parentElement.getBoundingClientRect();
        canvas.width = Math.max(300, Math.round(rect.width));
        canvas.height = Math.max(140, Math.round(rect.height));
    }
    resize();
    window.addEventListener('resize', resize);

    function project(x, y, z, w, h, yaw, zoom) {
        const cz = Math.cos(yaw), sz = Math.sin(yaw);
        const rx = x * cz - z * sz;
        const rz = x * sz + z * cz + 260;
        const scale = (300 * zoom) / Math.max(40, rz);
        return {
            sx: w * 0.5 + rx * scale,
            sy: h * 0.72 - y * scale,
            scale
        };
    }

    function drawBox3D(w, h, yaw, zoom, cx, cz, bw, bh, bd, fillTop, fillSide) {
        const hw = bw * 0.5, hd = bd * 0.5;
        const corners = [
            project(cx - hw, 0,  cz - hd, w, h, yaw, zoom),
            project(cx + hw, 0,  cz - hd, w, h, yaw, zoom),
            project(cx + hw, 0,  cz + hd, w, h, yaw, zoom),
            project(cx - hw, 0,  cz + hd, w, h, yaw, zoom),
            project(cx - hw, bh, cz - hd, w, h, yaw, zoom),
            project(cx + hw, bh, cz - hd, w, h, yaw, zoom),
            project(cx + hw, bh, cz + hd, w, h, yaw, zoom),
            project(cx - hw, bh, cz + hd, w, h, yaw, zoom)
        ];
        ctx.fillStyle = fillSide;
        ctx.beginPath();
        ctx.moveTo(corners[0].sx, corners[0].sy);
        ctx.lineTo(corners[1].sx, corners[1].sy);
        ctx.lineTo(corners[5].sx, corners[5].sy);
        ctx.lineTo(corners[4].sx, corners[4].sy);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = fillTop;
        ctx.beginPath();
        ctx.moveTo(corners[4].sx, corners[4].sy);
        ctx.lineTo(corners[5].sx, corners[5].sy);
        ctx.lineTo(corners[6].sx, corners[6].sy);
        ctx.lineTo(corners[7].sx, corners[7].sy);
        ctx.closePath();
        ctx.fill();
    }

    let lastT = performance.now();
    function render(now) {
        if (document.hidden || userSettings.showcase3d === false) {
            showcaseState.rafId = null;
            return;
        }
        const dt = Math.min(0.05, (now - lastT) / 1000);
        lastT = now;

        showcaseState.zoom += (showcaseState.targetZoom - showcaseState.zoom) * Math.min(1, dt * 4.5);
        showcaseState.yaw = Math.sin(now * 0.00038) * 0.24;

        const w = canvas.width, h = canvas.height;
        const aqi = Math.max(0, showcaseState.aqi || 0);
        const hazeNorm = Math.min(1, aqi / 500);
        const sky = ctx.createLinearGradient(0, 0, 0, h);
        if (aqi <= 100) {
            sky.addColorStop(0, '#09274d'); sky.addColorStop(1, '#124e82');
        } else if (aqi <= 200) {
            sky.addColorStop(0, '#10243d'); sky.addColorStop(1, '#634d28');
        } else if (aqi <= 300) {
            sky.addColorStop(0, '#1c1829'); sky.addColorStop(1, '#7c3a1d');
        } else {
            sky.addColorStop(0, '#1f1019'); sky.addColorStop(1, '#6e1922');
        }
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        /* Subtle 3D ground perspective grid */
        ctx.strokeStyle = 'rgba(148, 197, 255, 0.14)';
        ctx.lineWidth = 1;
        for (let gx = -240; gx <= 240; gx += 48) {
            const p1 = project(gx, 0, -140, w, h, showcaseState.yaw, showcaseState.zoom);
            const p2 = project(gx, 0, 140, w, h, showcaseState.yaw, showcaseState.zoom);
            ctx.beginPath(); ctx.moveTo(p1.sx, p1.sy); ctx.lineTo(p2.sx, p2.sy); ctx.stroke();
        }
        for (let gz = -120; gz <= 120; gz += 48) {
            const p1 = project(-240, 0, gz, w, h, showcaseState.yaw, showcaseState.zoom);
            const p2 = project(240, 0, gz, w, h, showcaseState.yaw, showcaseState.zoom);
            ctx.beginPath(); ctx.moveTo(p1.sx, p1.sy); ctx.lineTo(p2.sx, p2.sy); ctx.stroke();
        }

        const mode = (CITY_LANDMARKS[showcaseState.city] || CITY_LANDMARKS.ALL).mode;
        const sideCol = aqi > 300 ? 'rgba(42, 22, 32, 0.92)' : 'rgba(15, 34, 68, 0.92)';
        const topCol  = aqi > 300 ? 'rgba(248, 113, 113, 0.45)' : 'rgba(56, 189, 248, 0.55)';

        /* Distinct 3D silhouette landmarks per city */
        const towers = mode === 'india'
            ? [[-150,20,22,52], [-95,-15,24,68], [-35,10,20,44], [25,-10,22,60], [85,15,24,54], [145,-10,20,48]]
            : mode === 'mumbai'
                ? [[-160,10,24,86], [-115,-20,26,105], [-55,25,18,52], [45,15,22,74], [105,-15,24,94], [155,10,20,66]]
                : mode === 'delhi'
                    ? [[-155,15,24,48], [-95,-10,22,62], [-22,0,18,78], [22,0,18,78], [95,-10,24,56], [155,15,22,46]]
                    : [[-150,10,26,64], [-90,-15,24,84], [-30,15,26,72], [35,-10,24,90], [95,12,26,68], [150,-5,22,58]];

        towers.forEach(([bx, bz, bw, bh]) => {
            drawBox3D(w, h, showcaseState.yaw, showcaseState.zoom, bx, bz, bw, bh, bw, topCol, sideCol);
        });

        /* Special city architectural accents (Sea Link cables / India Gate arch / Charminar minarets) */
        ctx.strokeStyle = 'rgba(125, 211, 252, 0.72)';
        ctx.lineWidth = 1.6;
        if (mode === 'mumbai') {
            const pTop = project(0, 108, 0, w, h, showcaseState.yaw, showcaseState.zoom);
            const pBase = project(0, 0, 0, w, h, showcaseState.yaw, showcaseState.zoom);
            ctx.beginPath(); ctx.moveTo(pBase.sx, pBase.sy); ctx.lineTo(pTop.sx, pTop.sy); ctx.stroke();
            [-110, -70, -35, 35, 70, 110].forEach(dx => {
                const deck = project(dx, 14, 0, w, h, showcaseState.yaw, showcaseState.zoom);
                ctx.beginPath(); ctx.moveTo(pTop.sx, pTop.sy); ctx.lineTo(deck.sx, deck.sy); ctx.stroke();
            });
        } else if (mode === 'delhi') {
            const archL = project(-22, 78, 0, w, h, showcaseState.yaw, showcaseState.zoom);
            const archR = project(22, 78, 0, w, h, showcaseState.yaw, showcaseState.zoom);
            ctx.beginPath(); ctx.moveTo(archL.sx, archL.sy); ctx.lineTo(archR.sx, archR.sy); ctx.stroke();
        } else if (mode === 'hyderabad') {
            [-32, 32].forEach(mx => {
                drawBox3D(w, h, showcaseState.yaw, showcaseState.zoom, mx, 0, 10, 108, 10, '#7dd3fc', sideCol);
            });
        }

        /* Floating atmospheric particulates & haze veil calibrated by live AQI */
        const activeCount = Math.round(8 + hazeNorm * (showcaseState.particles.length - 8));
        ctx.fillStyle = aqi > 200 ? `rgba(251, 146, 60, ${0.25 + hazeNorm * 0.45})` : `rgba(186, 230, 253, ${0.22 + hazeNorm * 0.28})`;
        for (let i = 0; i < activeCount; i++) {
            const pt = showcaseState.particles[i];
            pt.x = (pt.x + pt.speed * dt * (0.6 + hazeNorm)) % 1;
            const px = pt.x * w;
            const py = pt.y * h * 0.9;
            ctx.beginPath();
            ctx.arc(px, py, pt.size * (0.8 + hazeNorm * 0.9), 0, Math.PI * 2);
            ctx.fill();
        }

        if (hazeNorm > 0.18) {
            const fog = ctx.createLinearGradient(0, h * 0.35, 0, h);
            const rgb = aqi > 300 ? '185, 28, 28' : (aqi > 200 ? '234, 88, 12' : '234, 179, 8');
            fog.addColorStop(0, `rgba(${rgb}, 0)`);
            fog.addColorStop(1, `rgba(${rgb}, ${(hazeNorm * 0.38).toFixed(2)})`);
            ctx.fillStyle = fog;
            ctx.fillRect(0, 0, w, h);
        }

        showcaseState.rafId = requestAnimationFrame(render);
    }

    const resume3D = () => {
        if (!document.hidden && userSettings.showcase3d !== false && showcaseState.rafId === null) {
            lastT = performance.now();
            showcaseState.rafId = requestAnimationFrame(render);
        }
    };
    showcaseResumers.push(resume3D);
    document.addEventListener('visibilitychange', resume3D);
    if (userSettings.showcase3d !== false) {
        showcaseState.rafId = requestAnimationFrame(render);
    }
}

/* ---------------- HELPERS & CPCB FORMULA MIRROR FOR PAST API TRENDS ---------------- */
/*
 * Resolves GPS coordinates for any station:
 *   1) Fast lookup in MUMBAI_COORDS_BY_NAME for known localities
 *   2) Cached lookup in localStorage (for custom added localities)
 *   3) Live Open-Meteo Geocoding API lookup (cached on success)
 *   4) Central Mumbai fallback if offline or not found
 */
const GEO_CACHE_KEY = 'aqi_geo_cache_v1';

function readGeoCache() {
    try { return JSON.parse(localStorage.getItem(GEO_CACHE_KEY) || '{}'); }
    catch (_) { return {}; }
}

function writeGeoCache(cache) {
    try { localStorage.setItem(GEO_CACHE_KEY, JSON.stringify(cache)); }
    catch (_) {}
}

async function resolveCoordsForStation(station) {
    const lower = (station.place || '').toLowerCase().trim();
    const cityLower = (station.city || '').toLowerCase().trim();
    for (const key of Object.keys(INDIA_COORDS_BY_NAME)) {
        if (lower.includes(key)) return INDIA_COORDS_BY_NAME[key];
    }

    const cacheKey = `${lower}|${cityLower || 'india'}`;
    const cache = readGeoCache();
    if (cache[cacheKey]) return cache[cacheKey];

    try {
        const query = `${station.place || ''} ${station.city || 'India'}`.trim();
        const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=1&format=json`;
        const res = await fetch(url);
        if (res.ok) {
            const data = await res.json();
            const first = data.results && data.results[0];
            if (first && typeof first.latitude === 'number' && typeof first.longitude === 'number') {
                const coords = { lat: Number(first.latitude.toFixed(4)), lon: Number(first.longitude.toFixed(4)) };
                cache[cacheKey] = coords;
                writeGeoCache(cache);
                return coords;
            }
        }
    } catch (_) {}

    if (INDIA_COORDS_BY_NAME[cityLower]) return INDIA_COORDS_BY_NAME[cityLower];
    return { lat: 19.0760, lon: 72.8777 };
}

function todayDDMMYYYY() {
    const d = new Date();
    return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;
}

function aqiColorHex(aqi) {
    const v = Number(aqi);
    if (isNaN(v) || v < 0) return '#64748b';
    if (v <= 50)  return '#22c55e';
    if (v <= 100) return '#84cc16';
    if (v <= 200) return '#eab308';
    if (v <= 300) return '#f97316';
    if (v <= 400) return '#ef4444';
    if (v <= 500) return '#b91c1c';
    return '#7f1d1d';
}

function categoryClass(cat) {
    const c = (cat || '').toLowerCase();
    if (c === 'good') return 'cat-good';
    if (c === 'satisfactory') return 'cat-satisfactory';
    if (c === 'moderate') return 'cat-moderate';
    if (c === 'poor') return 'cat-poor';
    if (c === 'very poor') return 'cat-verypoor';
    if (c === 'severe') return 'cat-severe';
    return 'cat-na';
}

function calcSubIdx(val, bps) {
    if (val == null || isNaN(val) || !isFinite(val) || val < 0) return -1;
    const aqiBp = [0, 50, 100, 200, 300, 400, 500, 600];
    for (let i = 0; i < 7; i++) {
        if (val <= bps[i + 1]) {
            return Math.round(((aqiBp[i + 1] - aqiBp[i]) / (bps[i + 1] - bps[i])) * (val - bps[i]) + aqiBp[i]);
        }
    }
    const slope = (aqiBp[7] - aqiBp[6]) / (bps[7] - bps[6]);
    return Math.min(999, Math.round(aqiBp[7] + slope * (val - bps[7])));
}

function calcCPCBFromDaily(pm10, pm25, no2, o3, coMg, so2) {
    const subs = [
        calcSubIdx(pm10, [0, 50,  100, 250, 350, 430,  510,  590]),
        calcSubIdx(pm25, [0, 30,  60,  90,  120, 250,  380,  510]),
        calcSubIdx(no2,  [0, 40,  80,  180, 280, 400,  520,  640]),
        calcSubIdx(o3,   [0, 50,  100, 168, 208, 748,  1288, 1828]),
        calcSubIdx(coMg, [0, 1.0, 2.0, 10,  17,  34,   51,   68]),
        calcSubIdx(so2,  [0, 40,  80,  380, 800, 1600, 2400, 3200])
    ];
    const validCount = subs.filter(v => v >= 0).length;
    if (validCount < 3 || (subs[0] < 0 && subs[1] < 0)) return -1;
    return Math.max(...subs);
}

/* Structured CPCB AQI health-action bands across 8 guidance dimensions + 6 risk tiers */
const AQI_ADVICE_BANDS = [
    {
        max: 50,
        tier: 1,
        tierName: 'Low Risk (Good)',
        urgency: 'Air quality is clean; enjoy full outdoor routines normally.',
        mask: 'No mask needed. Air is clean and well within CPCB safe limits.',
        exercise: 'Ideal for outdoor running, cycling, brisk walking, and open-air sports.',
        home: 'Open windows freely for fresh cross-ventilation throughout the day.',
        sensitive: 'Safe for children, seniors, and asthma patients without restrictions.',
        commute: 'Two-wheeler rides, cycling, and open-window commuting are all safe.',
        kids: 'Unrestricted school outdoor PT, playground games, and park visits.',
        purifier: 'Air purifier not required; natural sunlight and cross-breeze suffice between 7 AM - 6 PM.',
        recovery: 'Maintain normal 2.5L+ daily hydration and regular balanced meals.'
    },
    {
        max: 100,
        tier: 2,
        tierName: 'Mild Exposure (Satisfactory)',
        urgency: 'Acceptable air overall; minor caution during rush-hour road exposure.',
        mask: 'Generally not required; optional surgical or N95 mask near dusty construction or dense traffic.',
        exercise: 'Safe for normal outdoor workouts. Prefer morning hours (6-9 AM) away from main roads.',
        home: 'Good for natural ventilation; close road-facing windows during peak evening rush hour.',
        sensitive: 'Unusually sensitive individuals with asthma should keep rescue inhalers handy.',
        commute: 'Keep cab windows half-up near major junctions; wash face after long two-wheeler trips.',
        kids: 'Normal school outdoor activity allowed; hydrate children well during midday sun.',
        purifier: 'Best natural ventilation window: 11 AM - 4 PM. Damp-mop floors instead of dry sweeping.',
        recovery: 'Drink plenty of water; include Vitamin C fruits (amla, orange, guava) in daily diet.'
    },
    {
        max: 200,
        tier: 3,
        tierName: 'Moderate Concern (Moderate)',
        urgency: 'Breathing discomfort likely for sensitive groups; shorten prolonged outdoor exertion.',
        mask: 'Wear a well-fitted N95/FFP2 mask during commutes, two-wheeler rides, and dusty stretches.',
        exercise: 'Shorten intense outdoor cardio. Shift long runs or HIIT sessions to indoor gyms or parks.',
        home: 'Keep arterial-road windows closed; run a HEPA air purifier in bedrooms at low-medium speed.',
        sensitive: 'Children, elderly, and people with asthma, COPD, or heart conditions should pace outdoor time.',
        commute: 'Switch car AC to recirculation mode; wear an N95 helmet liner or mask on bikes/autos.',
        kids: 'Cap vigorous outdoor sports to 20-30 minutes; pause outdoor drills if children cough or wheeze.',
        purifier: 'Ventilate briefly around 1-3 PM only if calmer outdoors; run HEPA purifier in sleeping zones.',
        recovery: 'Increase fluids, consume ginger/turmeric warm drinks, and rinse nose/eyes after outdoor travel.'
    },
    {
        max: 300,
        tier: 4,
        tierName: 'High Health Risk (Poor)',
        urgency: 'Unhealthy on prolonged exposure; move exercise and family routines indoors.',
        mask: 'Wear a snug N95 mask whenever stepping outside for more than 10-15 minutes.',
        exercise: 'Avoid outdoor jogging, cycling, or field sports; move all workouts indoors.',
        home: 'Keep doors and windows sealed; run a HEPA air purifier on medium-high speed.',
        sensitive: 'High risk for asthma, COPD, pregnant women, and heart patients — avoid non-essential travel.',
        commute: 'Avoid open two-wheelers or autos during traffic peaks; keep cab AC strictly on internal recirculation.',
        kids: 'Move school PE, morning assemblies, and playgroups indoors until AQI drops below 200.',
        purifier: 'Keep windows shut all day; wet-mop floors daily and avoid candles, agarbatti, or indoor fumes.',
        recovery: 'Use warm saline nasal spray/gargles at night; eat antioxidant-rich greens, nuts, and omega-3 foods.'
    },
    {
        max: 400,
        tier: 5,
        tierName: 'Severe Warning (Very Poor)',
        urgency: 'Respiratory illness risk across population; minimize all outdoor exposure.',
        mask: 'Mandatory N95/N99 mask outdoors. Cloth and surgical masks fail to block fine particulates.',
        exercise: 'Cancel all outdoor physical exertion immediately; keep indoor movement light and gentle.',
        home: 'Seal window & door gaps with draft strips, zero indoor smoke, and run HEPA purifiers 24x7.',
        sensitive: 'Strict indoor stay advised for kids, seniors, and anyone with respiratory or cardiac conditions.',
        commute: 'Work from home if feasible; cancel two-wheeler errands and avoid basement/tunnel bottlenecks.',
        kids: 'Cancel all outdoor school activities; keep inhalers, spacers, and nebulizers checked and accessible.',
        purifier: 'Set HEPA purifier to Turbo/High in occupied rooms; check pre-filters weekly for heavy soot load.',
        recovery: 'Monitor resting breathlessness, use steam inhalation, stay hydrated, and consult a doctor if symptomatic.'
    },
    {
        max: Infinity,
        tier: 6,
        tierName: 'Emergency Alert (Severe)',
        urgency: 'Hazardous health emergency; protect indoor clean air continuously.',
        mask: 'Emergency level: N95/N99 respirator strictly mandatory even for brief trips outside.',
        exercise: 'Zero outdoor activity. Avoid strenuous indoor exercise unless inside a HEPA-filtered room.',
        home: 'Maintain one sealed clean-air bedroom with continuous HEPA filtration and damp-cleaned surfaces.',
        sensitive: 'Severe hazard for all groups. Seek immediate medical care for wheezing, chest tightness, or dizziness.',
        commute: 'Defer all non-essential travel; strictly avoid open vehicles and congested industrial/highway corridors.',
        kids: 'Keep children strictly indoors in filtered rooms; watch closely for persistent cough or fatigue.',
        purifier: 'Run purifiers continuously on high CADR; ensure kitchen exhaust is used during cooking to avoid indoor spikes.',
        recovery: 'Keep emergency medical contacts ready, stay well-hydrated, and avoid any indoor combustion or aerosols.'
    }
];

const INSUFFICIENT_ADVICE_BAND = {
    tier: 0,
    tierName: 'Insufficient Data',
    urgency: 'Sensor coverage below 16h or offline; verify readings with nearby stations.',
    mask: 'Insufficient data for this locality. Check nearby monitored stations or wear N95 in traffic.',
    exercise: 'Insufficient sensor data. Gauge visible haze or check an adjacent station before vigorous runs.',
    home: 'Insufficient data. Keep road-facing windows closed during peak traffic until fresh data syncs.',
    sensitive: 'Insufficient data. Sensitive groups should keep standard precautions and rescue medication ready.',
    commute: 'Check adjacent stations along your route before planning open two-wheeler commutes.',
    kids: 'Verify nearby locality AQI before scheduling extended outdoor school sports.',
    purifier: 'Use auto-mode on indoor air quality monitors or purifiers if haze is visible.',
    recovery: 'Stay hydrated and click "Sync Live AQI" in Official Mode to refresh station sensors.'
};

/* Tailored Actionable Health Recommendations across 8 action cards + risk meter + 8 pollutants */
function updateHealthActionCards(aqi, culprit, cAdvisory, riskTier = 0) {
    lastDetailState = { aqi, culprit, cAdvisory, riskTier };
    const v = parseInt(aqi);
    const band = (isNaN(v) || v < 0)
        ? INSUFFICIENT_ADVICE_BAND
        : (AQI_ADVICE_BANDS.find(b => v <= b.max) || AQI_ADVICE_BANDS[AQI_ADVICE_BANDS.length - 1]);

    const resolvedTier = riskTier > 0 ? riskTier : band.tier;

    const culpritMap = {
        'PM10': 'PM10 (coarse road dust, soil resuspension & construction particulates) is driving this locality’s AQI. Avoid active construction corridors and wear an N95 mask near unpaved roads.',
        'PM2.5': 'PM2.5 (ultrafine combustion, diesel exhaust & biomass smoke) is the primary culprit. These particles enter deep alveoli and bloodstream — rely on N95 filtration and HEPA indoor air.',
        'NO2': 'NO2 (vehicular & thermal combustion gas) is elevated. Avoid idling traffic junctions, signal queues, and poorly ventilated underground parking.',
        'O3': 'Ground-level Ozone (O3) spikes under strong afternoon sunlight. Complete outdoor errands or walks early morning or after sunset when ozone subsides.',
        'CO': 'Carbon Monoxide (CO) is elevated — avoid congested tunnels, low-lying intersections, and enclosed basements with running engines.',
        'SO2': 'Sulphur Dioxide (SO2) from industrial boilers and heavy fuel burning is elevated; asthma patients should remain indoors with sealed windows.',
        'NH3': 'Ammonia (NH3) from waste decomposition, fertilizer handling, or industrial leaks is elevated; limit lingering near waste-processing zones and rinse eyes/throat if irritated.',
        'Pb': 'Airborne Lead (Pb) from industrial metal smelting, battery recycling, or heavy dust is elevated; prevent barefoot/outdoor floor dust ingestion and wet-wipe surfaces often.'
    };

    const setElText = (id, text) => {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    };

    setElText('advRiskTierLabel', resolvedTier > 0
        ? `CPCB Risk Tier: ${resolvedTier} / 6 • ${band.tierName}`
        : `CPCB Risk Tier: -- / 6 • ${band.tierName}`);
    setElText('advRiskUrgency', band.urgency);

    document.querySelectorAll('#advRiskMeter .risk-seg').forEach(seg => {
        const segTier = parseInt(seg.dataset.tier);
        seg.classList.toggle('active', resolvedTier > 0 && segTier <= resolvedTier);
    });

    setElText('advMask', band.mask);
    setElText('advExercise', band.exercise);
    setElText('advHome', band.home);
    setElText('advSensitive', band.sensitive);
    setElText('advCommute', band.commute);
    setElText('advKids', band.kids);
    setElText('advPurifier', band.purifier);
    setElText('advRecovery', band.recovery);

    document.querySelectorAll('#healthActionGrid .advice-card').forEach(card => {
        card.classList.remove('advice-priority');
        card.querySelector('.advice-priority-pill')?.remove();
    });
    const profile = HEALTH_PROFILE_META[userSettings.healthProfile] || HEALTH_PROFILE_META.general;
    if (profile.cardId) {
        const targetEl = document.getElementById(profile.cardId);
        const targetCard = targetEl ? targetEl.closest('.advice-card') : null;
        if (targetCard) {
            targetCard.classList.add('advice-priority');
            const badge = document.createElement('span');
            badge.className = 'advice-priority-pill';
            badge.textContent = `Priority • ${profile.label}`;
            targetCard.insertBefore(badge, targetCard.firstChild);
        }
    }

    setElText('advCulpritTitle',
        culprit && culprit !== 'NONE' ? `Primary Culprit: ${culprit}` : 'C Backend Health Summary');
    setElText('advCulpritText',
        (culpritMap[culprit] || '') + (cAdvisory ? `  [C Engine Advisory: ${cAdvisory}]` : ''));
}

/* ---------------- SMOOTH SCROLLING & SCROLL-SPY ---------------- */
function scrollToSection(sectionId, evt = null) {
    if (evt) evt.preventDefault();
    const el = document.getElementById(sectionId);
    if (!el || el.classList.contains('hidden')) return;
    if (el.classList.contains('reveal')) el.classList.add('revealed');
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function initScrollExperience() {
    const progressBar = document.getElementById('scrollProgress');
    window.addEventListener('scroll', () => {
        const scrollTop = window.scrollY;
        const docHeight = document.documentElement.scrollHeight - window.innerHeight;
        const pct = docHeight > 0 ? (scrollTop / docHeight) * 100 : 0;
        progressBar.style.width = `${Math.min(100, Math.max(0, pct))}%`;
    }, { passive: true });

    /* threshold: 0 ensures tall mobile sections (e.g. 30 stacked cards) reveal immediately on entry */
    const revealObs = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) entry.target.classList.add('revealed');
        });
    }, { threshold: 0, rootMargin: '0px 0px -20px 0px' });
    document.querySelectorAll('.reveal').forEach(el => revealObs.observe(el));

    const spyObs = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                const id = entry.target.id;
                document.querySelectorAll('.nav-link[data-target], .rail-dot[data-target]').forEach(link => {
                    link.classList.toggle('active', link.dataset.target === id);
                });
            }
        });
    }, { threshold: 0, rootMargin: '-28% 0px -56% 0px' });

    document.querySelectorAll('section[id]').forEach(sec => spyObs.observe(sec));
    document.querySelectorAll('.nav-link[data-target], .rail-dot[data-target]').forEach(link => {
        link.addEventListener('click', (e) => scrollToSection(link.dataset.target, e));
    });
}

function escapeHtml(val) {
    return String(val ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function downloadCsv(filename, headers, rows) {
    const csvCell = (v) => {
        const s = String(v ?? '');
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [headers.map(csvCell).join(','), ...rows.map(r => r.map(csvCell).join(','))];
    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

function exportAqiCsv() {
    if (stationsCache.length === 0) {
        showToast('No station data available to export.', true);
        return;
    }
    downloadCsv(
        `india-aqi-${currentCityFilter.toLowerCase()}-${todayDDMMYYYY()}.csv`,
        ['Station ID', 'Locality', 'City', 'PM10', 'PM2.5', 'AQI', 'Status'],
        stationsCache.map(s => [s.id, s.place, s.city, s.pm10, s.pm25, s.aqi, s.status])
    );
    showToast(`Exported ${currentCityFilter === 'ALL' ? 'All Cities' : currentCityFilter} AQI report to CSV.`);
}

function exportAlertsCsv() {
    if (alertsCache.length === 0) {
        showToast('No audit alerts available to export.', true);
        return;
    }
    downloadCsv(
        `industrial-audits-${todayDDMMYYYY()}.csv`,
        ['Industry ID', 'Industrial Unit', 'Audit Date', 'Status', 'Total Excess', 'Simulated Penalty (INR)'],
        alertsCache.map(a => [a.industryId, a.name, a.date, a.status, a.excess, a.penalty])
    );
    showToast('Exported industrial audit alerts to CSV.');
}

/* ---------------- API BRIDGE & CONCURRENCY CONTROL ---------------- */
const activeRequestControllers = {};

function createSupersedingSignal(key) {
    if (activeRequestControllers[key]) {
        activeRequestControllers[key].abort();
    }
    const controller = new AbortController();
    activeRequestControllers[key] = controller;
    return controller.signal;
}

/* Sends POST request to Server.java, displays formatted JSON in C Console, and handles 401 expiry */
async function apiPost(endpoint, params = {}, signal = null) {
    const body = new URLSearchParams(params);
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
    if (officialSessionToken) headers['X-Session-Token'] = officialSessionToken;
    const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: body.toString(),
        signal
    });
    const text = await res.text();
    const consoleEl = document.getElementById('rawConsole');
    let data;
    try {
        data = JSON.parse(text);
        if (consoleEl) consoleEl.textContent = JSON.stringify(data, null, 2);
    } catch (e) {
        if (consoleEl) consoleEl.textContent = text;
        data = { ok: false, error: text || `HTTP ${res.status}` };
    }
    if (consoleEl && data && (data.ok === false || !res.ok)) consoleEl.classList.remove('hidden');

    /* If server restarted and cleared in-memory sessions, revert cleanly to Public Mode */
    if (res.status === 401 && endpoint !== '/api/login' && isOfficialActive()) {
        officialSessionToken = null;
        officialAuthenticated = false;
        setOfficialMode(false);
        showToast('Official session expired (server restarted). Please log in again.', true);
        const modal = document.getElementById('loginModal');
        if (modal) modal.classList.remove('hidden');
    }
    return data;
}

function showToast(msg, isError = false) {
    const t = document.getElementById('statusToast');
    t.textContent = msg;
    t.className = 'toast' + (isError ? ' error' : '');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.add('hidden'), 5000);
}

function toggleConsole() {
    document.getElementById('rawConsole').classList.toggle('hidden');
}

/* ---------------- CHARTS (Chart.js) ---------------- */
function getChartThemeColors() {
    const isLight = isLightSurface();
    return {
        gridColor: isLight ? 'rgba(15, 23, 42, 0.1)' : 'rgba(148, 163, 184, 0.12)',
        subtleGrid: isLight ? 'rgba(15, 23, 42, 0.06)' : 'rgba(148, 163, 184, 0.08)',
        mutedTick: isLight ? '#475569' : '#94a3b8',
        labelTick: isLight ? '#1e293b' : '#cbd5e1',
        strongLabel: isLight ? '#0f172a' : '#e2e8f0'
    };
}

function createDarkChart(existingChart, canvasId, config) {
    if (typeof Chart === 'undefined') return existingChart;
    const canvas = document.getElementById(canvasId);
    if (!canvas) return existingChart;
    if (existingChart) existingChart.destroy();
    return new Chart(canvas, config);
}

function renderCityBarChart() {
    const isPhone = window.innerWidth < 640;
    const themeColors = getChartThemeColors();
    const showCitiesOverview = currentCityFilter === 'ALL' && citySummariesCache.length > 1;
    const labels = showCitiesOverview
        ? citySummariesCache.map(c => c.city)
        : stationsCache.map(s => s.place);
    const values = showCitiesOverview
        ? citySummariesCache.map(c => (c.averageAqi == null ? 0 : Math.round(Number(c.averageAqi))))
        : stationsCache.map(s => isNaN(parseInt(s.aqi)) ? 0 : parseInt(s.aqi));

    cityBarChart = createDarkChart(cityBarChart, 'cityBarChart', {
        type: 'bar',
        data: {
            labels,
            datasets: [{
                label: showCitiesOverview ? 'City Average CPCB AQI' : 'Locality CPCB AQI',
                data: values,
                backgroundColor: values.map(v => aqiColorHex(v)),
                borderRadius: 7,
                maxBarThickness: isPhone ? 28 : 42
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            onClick: (_, elements) => {
                if (elements.length > 0) {
                    const idx = elements[0].index;
                    if (showCitiesOverview) selectCity(citySummariesCache[idx].city);
                    else inspectStation(stationsCache[idx].id);
                }
            },
            plugins: {
                legend: { display: false },
                tooltip: {
                    callbacks: {
                        afterLabel: () => showCitiesOverview ? 'Tap bar to view stations in this city' : 'Tap bar to inspect locality'
                    }
                }
            },
            scales: {
                x: {
                    ticks: {
                        color: themeColors.labelTick,
                        font: { size: isPhone ? 10 : 11 },
                        maxRotation: isPhone ? 45 : 25,
                        autoSkip: isPhone
                    },
                    grid: { display: false }
                },
                y: {
                    beginAtZero: true,
                    ticks: { color: themeColors.mutedTick, font: { size: isPhone ? 10 : 11 } },
                    grid: { color: themeColors.gridColor }
                }
            }
        }
    });
}

function renderPollutantBarChart(rows) {
    lastPollutantRows = rows;
    const themeColors = getChartThemeColors();
    pollutantBarChart = createDarkChart(pollutantBarChart, 'pollutantBarChart', {
        type: 'bar',
        data: {
            labels: rows.map(r => r.name),
            datasets: [{
                label: '% of CPCB Safe Limit',
                data: rows.map(r => r.pct),
                backgroundColor: rows.map(r => r.over ? '#ef4444' : (r.pct > 75 ? '#eab308' : '#22c55e')),
                borderRadius: 6
            }]
        },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: {
                    callbacks: {
                        label: (ctx) => `${ctx.raw}% of safe limit (100% = CPCB limit)`
                    }
                }
            },
            scales: {
                x: {
                    beginAtZero: true,
                    suggestedMax: 120,
                    ticks: { color: themeColors.mutedTick, callback: v => v + '%' },
                    grid: { color: themeColors.gridColor }
                },
                y: { ticks: { color: themeColors.strongLabel, font: { weight: '600' } }, grid: { display: false } }
            }
        }
    });
}

function renderHistoryLineChart() {
    if (lastHistoryDailyData.length === 0) return;
    const themeColors = getChartThemeColors();
    const keyMap = {
        aqi: { field: 'aqi', label: 'Daily Avg Indian AQI (CPCB)', color: '#38bdf8' },
        pm25: { field: 'pm25', label: 'Daily Avg PM2.5 (µg/m³)', color: '#c084fc' },
        pm10: { field: 'pm10', label: 'Daily Avg PM10 (µg/m³)', color: '#fb923c' }
    };
    const cfg = keyMap[currentHistoryMetric] || keyMap.aqi;

    historyLineChart = createDarkChart(historyLineChart, 'historyLineChart', {
        type: 'line',
        data: {
            labels: lastHistoryDailyData.map(d => d.label),
            datasets: [{
                label: cfg.label,
                data: lastHistoryDailyData.map(d => d[cfg.field]),
                borderColor: cfg.color,
                backgroundColor: cfg.color + '28',
                fill: true,
                tension: 0.35,
                pointRadius: 4,
                pointHoverRadius: 7,
                pointBackgroundColor: cfg.color
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { labels: { color: themeColors.strongLabel } }
            },
            scales: {
                x: { ticks: { color: themeColors.mutedTick, maxTicksLimit: 10 }, grid: { color: themeColors.subtleGrid } },
                y: { beginAtZero: true, ticks: { color: themeColors.mutedTick }, grid: { color: themeColors.gridColor } }
            }
        }
    });
}

function refreshActiveCharts() {
    if (stationsCache.length > 0 || citySummariesCache.length > 0) renderCityBarChart();
    if (lastPollutantRows.length > 0) renderPollutantBarChart(lastPollutantRows);
    if (lastHistoryDailyData.length > 0) renderHistoryLineChart();
}

/* ---------------- API LOADING SCREEN HELPERS ---------------- */
function showApiLoader(title = 'Fetching Live Data...', sub = 'Connecting to Open-Meteo API...', pct = 35) {
    const el = document.getElementById('apiLoader');
    if (!el) return;
    document.getElementById('apiLoaderTitle').textContent = title;
    document.getElementById('apiLoaderSub').textContent = sub;
    document.getElementById('apiLoaderBar').style.width = `${pct}%`;
    el.classList.remove('hidden');
}

function hideApiLoader() {
    const el = document.getElementById('apiLoader');
    if (el) el.classList.add('hidden');
}

/* ---------------- LIVE & PAST OPEN-METEO API INTEGRATION ---------------- */
async function fetchLivePollutants(stations) {
    const resolved = await Promise.all(stations.map(s => resolveCoordsForStation(s)));
    const lats = resolved.map(c => c.lat);
    const lons = resolved.map(c => c.lon);

    const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lats.join(',')}&longitude=${lons.join(',')}&current=pm10,pm2_5,nitrogen_dioxide,ozone,carbon_monoxide,sulphur_dioxide,ammonia`;
    const res = await fetch(url);
    if (!res.ok) throw new Error('Live API unavailable');
    const data = await res.json();
    const list = Array.isArray(data) ? data : [data];

    const mapped = {};
    list.forEach((item, idx) => {
        const cur = item.current || {};
        mapped[stations[idx].id] = [
            cur.pm10 != null ? Number(cur.pm10.toFixed(1)) : -1,
            cur.pm2_5 != null ? Number(cur.pm2_5.toFixed(1)) : -1,
            cur.nitrogen_dioxide != null ? Number(cur.nitrogen_dioxide.toFixed(1)) : -1,
            cur.ozone != null ? Number(cur.ozone.toFixed(1)) : -1,
            cur.carbon_monoxide != null ? Number((cur.carbon_monoxide / 1000).toFixed(2)) : -1,
            cur.sulphur_dioxide != null ? Number(cur.sulphur_dioxide.toFixed(1)) : -1,
            cur.ammonia != null ? Number(cur.ammonia.toFixed(1)) : -1,
            -1
        ];
    });
    return mapped;
}

/* Pure aggregation helper: converts Open-Meteo hourly arrays into sorted CPCB daily averages */
function aggregateDailyOpenMeteo(hourly) {
    const h = hourly || {};
    const times = h.time || [];
    const byDay = {};

    times.forEach((t, i) => {
        const day = t.slice(0, 10);
        if (!byDay[day]) byDay[day] = { pm10: [], pm25: [], no2: [], o3: [], co: [], so2: [] };
        if (h.pm10?.[i] != null) byDay[day].pm10.push(h.pm10[i]);
        if (h.pm2_5?.[i] != null) byDay[day].pm25.push(h.pm2_5[i]);
        if (h.nitrogen_dioxide?.[i] != null) byDay[day].no2.push(h.nitrogen_dioxide[i]);
        if (h.ozone?.[i] != null) byDay[day].o3.push(h.ozone[i]);
        if (h.carbon_monoxide?.[i] != null) byDay[day].co.push(h.carbon_monoxide[i] / 1000);
        if (h.sulphur_dioxide?.[i] != null) byDay[day].so2.push(h.sulphur_dioxide[i]);
    });

    const avgArr = arr => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : -1;
    const max8HrAvg = arr => {
        if (!arr.length) return -1;
        if (arr.length < 8) return avgArr(arr);
        let best = -1;
        for (let i = 0; i <= arr.length - 8; i++) {
            let sum = 0;
            for (let k = 0; k < 8; k++) sum += arr[i + k];
            const mean = sum / 8;
            if (mean > best) best = mean;
        }
        return best;
    };
    return Object.keys(byDay).sort().map(day => {
        const d = byDay[day];
        const pm10 = Number(avgArr(d.pm10).toFixed(1));
        const pm25 = Number(avgArr(d.pm25).toFixed(1));
        const aqi = calcCPCBFromDaily(pm10, pm25, avgArr(d.no2), max8HrAvg(d.o3), max8HrAvg(d.co), avgArr(d.so2));
        const parts = day.split('-');
        return { day, label: `${parts[2]}/${parts[1]}`, pm10, pm25, aqi };
    });
}

async function loadApiPastHistory(showOverlay = false) {
    const id = document.getElementById('historyStationSelect').value;
    const station = stationsCache.find(s => s.id === id);
    if (!station) return;

    const signal = createSupersedingSignal('apiHistory');
    const coords = await resolveCoordsForStation(station);
    if (signal.aborted) return;

    const summaryEl = document.getElementById('historyApiSummary');
    summaryEl.textContent = `Fetching past ${currentHistoryDays} days of atmospheric history for ${station.place}...`;

    if (showOverlay) {
        showApiLoader(
            `Loading ${currentHistoryDays}-Day History`,
            `Pulling past hourly readings for ${station.place} from Open-Meteo...`,
            45
        );
    }

    let wasAborted = false;
    try {
        const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${coords.lat}&longitude=${coords.lon}&hourly=pm10,pm2_5,nitrogen_dioxide,ozone,carbon_monoxide,sulphur_dioxide&past_days=${currentHistoryDays}&forecast_days=1&timezone=Asia%2FKolkata`;
        const res = await fetch(url, { signal });
        if (!res.ok) throw new Error('Historical API request failed');
        if (showOverlay) showApiLoader(`Processing CPCB Sub-Indices...`, `Aggregating daily trends for ${station.place}`, 85);

        const json = await res.json();
        lastHistoryDailyData = aggregateDailyOpenMeteo(json.hourly);

        const aqis = lastHistoryDailyData.map(d => d.aqi).filter(v => v >= 0);
        if (aqis.length === 0) {
            summaryEl.textContent = `${station.place}: Open-Meteo returned no valid hourly pollutant readings for this range.`;
            return;
        }
        const minAqi = Math.min(...aqis);
        const maxAqi = Math.max(...aqis);
        const avgAqi = (aqis.reduce((a, b) => a + b, 0) / aqis.length).toFixed(1);

        summaryEl.textContent = `${station.place} (${currentHistoryDays}-Day Open-Meteo History): Avg AQI ${avgAqi}  |  Best Day: ${minAqi}  |  Peak Day: ${maxAqi}`;
        renderHistoryLineChart();
    } catch (err) {
        if (err && err.name === 'AbortError') {
            wasAborted = true;
            return;
        }
        summaryEl.textContent = `Could not reach Open-Meteo archive (check internet). Showing C backend saved history below.`;
    } finally {
        if (showOverlay && !wasAborted) hideApiLoader();
    }
}

async function loadStationHistory(targetId = null) {
    const id = targetId || document.getElementById('historyStationSelect').value;
    if (!id) return;

    let data;
    try {
        data = await apiPost('/api/history', { id }, createSupersedingSignal('cHistory'));
    } catch (err) {
        if (err && err.name === 'AbortError') return;
        throw err;
    }

    const tbody = document.getElementById('cHistoryTableBody');
    const summaryEl = document.getElementById('cHistorySummary');
    tbody.innerHTML = '';

    if (data.error) {
        summaryEl.textContent = data.error;
        tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:#f87171;">${escapeHtml(data.error)}</td></tr>`;
        return;
    }

    const records = data.records || [];
    for (const r of records) {
        const tr = document.createElement('tr');
        const aqiDisplay = (r.aqi === null || r.aqi === undefined) ? 'N/A' : escapeHtml(r.aqi);
        tr.innerHTML = `
            <td data-label="Date"><strong>${escapeHtml(r.date)}</strong></td>
            <td data-label="PM10">${Number(r.pm10).toFixed(1)}</td>
            <td data-label="PM2.5">${Number(r.pm25).toFixed(1)}</td>
            <td data-label="AQI"><strong>${aqiDisplay}</strong></td>
            <td data-label="Category"><span class="badge ${categoryClass(r.category)}">${escapeHtml(r.category)}</span></td>
            <td data-label="Culprit">${escapeHtml(r.culprit)}</td>
        `;
        tbody.appendChild(tr);
    }

    if (data.validCount > 0) {
        summaryEl.textContent = `History Summary: Records=${data.count} | Min=${data.min} | Max=${data.max} | Avg=${Number(data.avg).toFixed(1)} | Trend=${data.trend}`;
    } else {
        summaryEl.textContent = 'No valid historical AQI readings found.';
    }

    if (tbody.children.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:#94a3b8;">No historical entries stored yet in AQI_DATA.DAT for this station.</td></tr>';
    }
}

/* Syncs all stations in the active city filter (chunked in groups of 15 for multi-city scale) */
async function syncAllMumbaiLive() {
    if (!isOfficialActive() || stationsCache.length === 0) return;
    const btn = document.getElementById('syncLiveAllBtn');
    const scopeLabel = currentCityFilter === 'ALL' ? 'All Cities' : currentCityFilter;
    btn.disabled = true;
    btn.textContent = `Syncing ${scopeLabel}...`;
    showApiLoader(`Syncing Live ${scopeLabel} AQI`, 'Fetching real-time satellite & sensor data from Open-Meteo...', 15);

    try {
        const chunkSize = 15;
        const dateStr = todayDDMMYYYY();
        let totalUpdated = 0;

        for (let start = 0; start < stationsCache.length; start += chunkSize) {
            const chunk = stationsCache.slice(start, start + chunkSize);
            const liveMap = await fetchLivePollutants(chunk);

            const pct = Math.round(25 + (Math.min(start + chunkSize, stationsCache.length) / stationsCache.length) * 65);
            showApiLoader(
                `Updating C Backend (${Math.min(start + chunkSize, stationsCache.length)}/${stationsCache.length})`,
                `Computing CPCB AQI & saving ${scopeLabel} stations in C...`,
                pct
            );

            const payload = { date: dateStr, hours: 24 };
            let count = 0;
            for (const s of chunk) {
                const vals = liveMap[s.id];
                if (!vals) continue;
                payload['id_' + count] = s.id;
                for (let j = 0; j < 8; j++) {
                    payload[`p_${count}_${j}`] = vals[j];
                }
                count++;
            }
            payload.count = count;

            const out = await apiPost('/api/sync-batch', payload);
            if (!out || !out.ok) {
                showToast(out?.error || 'Batch sync failed in C backend.', true);
                return;
            }
            totalUpdated += (out.updated || 0);
        }

        showApiLoader('Refreshing Dashboard...', 'Reloading updated C reports & charts', 96);
        await loadReport();
        await loadDetail();
        await loadStationHistory();
        showToast(`Synced live Open-Meteo readings for ${totalUpdated} stations (${scopeLabel})!`);
    } catch (err) {
        showToast('Could not reach Open-Meteo API. Check internet connection.', true);
    } finally {
        hideApiLoader();
        btn.disabled = false;
        btn.textContent = currentCityFilter === 'ALL' ? 'Sync Live AQI (All Cities)' : `Sync Live AQI (${currentCityFilter})`;
    }
}

async function previewOfficialCPCB() {
    const key = document.getElementById('cpcbApiKey').value.trim();
    const box = document.getElementById('cpcbPreviewBox');
    if (!key) { showToast('Please paste a free data.gov.in API key first.', true); return; }
    box.classList.remove('hidden');
    box.textContent = 'Contacting official data.gov.in CPCB API for Mumbai...';
    showApiLoader('Fetching Official CPCB Feed', 'Querying Govt. of India data.gov.in Mumbai stations...', 50);
    try {
        const url = `https://api.data.gov.in/resource/3b01bcb8-0b14-4abf-b6f2-c1bfd384ba69?api-key=${encodeURIComponent(key)}&format=json&filters[city]=Mumbai&limit=25`;
        const res = await fetch(url);
        const json = await res.json();
        const recs = json.records || [];
        if (recs.length === 0) { box.textContent = 'No live records returned. Check API key.'; return; }
        const summary = recs.slice(0, 8)
            .map(r => `${escapeHtml(r.station)} (${escapeHtml(r.pollutant_id)}: avg ${escapeHtml(r.pollutant_avg)})`).join(' • ');
        box.innerHTML = `<strong>Official CPCB Live Feed (${recs.length} readings):</strong><br>${summary}`;
    } catch (e) {
        box.textContent = 'Could not reach data.gov.in directly from browser.';
    } finally {
        hideApiLoader();
    }
}

async function fillStationFromLiveAPI() {
    const id = document.getElementById('aqiStationSelect').value;
    const station = stationsCache.find(s => s.id === id);
    if (!station) return;
    showApiLoader('Fetching Live Station Readings', `Pulling real-time pollutants for ${station.place}...`, 55);
    try {
        const liveMap = await fetchLivePollutants([station]);
        const vals = liveMap[id];
        if (vals) {
            document.getElementById('aqiDate').value = todayDDMMYYYY();
            document.getElementById('aqiHours').value = 24;
            for (let i = 0; i < 8; i++) document.getElementById('p' + i).value = vals[i];
            showToast(`Fetched live values for ${station.place}. Click Save to calculate AQI in C!`);
        }
    } catch (err) {
        showToast('Failed to fetch live API values.', true);
    } finally {
        hideApiLoader();
    }
}

/* ---------------- CORE REPORT, DETAIL & ALERTS PARSERS ---------------- */
function syncActiveCityPillsUI(city) {
    const activeCity = (city || 'ALL').toLowerCase();
    document.querySelectorAll('#heroCityPillBar .city-pill, #cityPillBar .city-pill').forEach(btn => {
        const btnCity = (btn.dataset.city || 'ALL').toLowerCase();
        btn.classList.toggle('active', btnCity === activeCity);
    });
}

function populateCityPillBar(barEl, totalStations, compact = false) {
    if (!barEl) return;
    barEl.innerHTML = '';

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.dataset.city = 'ALL';
    allBtn.className = 'city-pill' + (currentCityFilter === 'ALL' ? ' active' : '');
    allBtn.innerHTML = `${compact ? 'All' : 'All Cities'} <span class="city-pill-badge">${totalStations}</span>`;
    allBtn.onclick = () => selectCity('ALL');
    barEl.appendChild(allBtn);

    citySummariesCache.forEach(c => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.city = c.city;
        btn.className = 'city-pill' + (currentCityFilter.toLowerCase() === c.city.toLowerCase() ? ' active' : '');
        const avgLabel = c.averageAqi != null ? Math.round(c.averageAqi) : 'N/A';
        btn.innerHTML = `${escapeHtml(c.city)} <span class="city-pill-badge">${compact ? escapeHtml(avgLabel) : `AQI ${escapeHtml(avgLabel)}`}</span>`;
        btn.onclick = () => selectCity(c.city);
        barEl.appendChild(btn);
    });
}

function selectCity(city) {
    currentCityFilter = city || 'ALL';
    const sel = document.getElementById('cityFilter');
    if (sel) sel.value = currentCityFilter;
    syncActiveCityPillsUI(currentCityFilter);
    loadReport().then(ok => {
        if (ok && stationsCache.length > 0) {
            const firstId = stationsCache[0].id;
            loadDetail(firstId);
            loadStationHistory(firstId);
            loadApiPastHistory();
        }
    });
}

function renderCityPills() {
    const sel = document.getElementById('cityFilter');
    if (sel) {
        const prev = currentCityFilter;
        sel.innerHTML = '<option value="ALL">All Cities</option>';
        availableCitiesCache.forEach(c => {
            const opt = document.createElement('option');
            opt.value = c;
            opt.textContent = c;
            sel.appendChild(opt);
        });
        sel.value = availableCitiesCache.includes(prev) ? prev : 'ALL';
    }

    const totalStations = citySummariesCache.reduce((sum, c) => sum + (c.stationCount || 0), 0);
    populateCityPillBar(document.getElementById('heroCityPillBar'), totalStations, true);
    populateCityPillBar(document.getElementById('cityPillBar'), totalStations, false);
}

function renderAQITable() {
    const searchEl = document.getElementById('stationSearch');
    const catEl = document.getElementById('categoryFilter');
    const tbody = document.getElementById('aqiTableBody');
    if (!tbody) return;

    const query = (searchEl ? searchEl.value : '').toLowerCase();
    const catFilter = catEl ? catEl.value : 'ALL';
    const threshold = Number(userSettings.alertThreshold || 150);
    tbody.innerHTML = '';

    const filtered = stationsCache.filter(s => {
        const matchesText = s.place.toLowerCase().includes(query) || s.city.toLowerCase().includes(query) || s.id.includes(query);
        const matchesCat = (catFilter === 'ALL') || (s.status.toLowerCase() === catFilter.toLowerCase());
        return matchesText && matchesCat;
    });

    if (filtered.length === 0) {
        tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:#94a3b8;">No matching stations found.</td></tr>';
        return;
    }

    filtered.forEach(s => {
        const tr = document.createElement('tr');
        const idSafe = escapeHtml(s.id);
        const aqiNum = parseInt(s.aqi);
        const overUserLimit = !isNaN(aqiNum) && aqiNum > threshold;
        if (overUserLimit) tr.className = 'row-alert-over';

        const limitTag = overUserLimit ? `<span class="threshold-flag">&gt;${threshold}</span>` : '';
        const delBtn = isOfficialActive()
            ? `<button type="button" class="btn btn-danger btn-small" data-action="delete" data-id="${idSafe}">Delete</button>`
            : '';
        tr.innerHTML = `
            <td data-label="ID">${idSafe}</td>
            <td data-label="Locality"><strong>${escapeHtml(s.place)}</strong></td>
            <td data-label="City">${escapeHtml(s.city)}</td>
            <td data-label="PM10" class="${parseFloat(s.pm10) > 100 ? 'diff-over' : ''}">${escapeHtml(s.pm10)}</td>
            <td data-label="PM2.5" class="${parseFloat(s.pm25) > 60 ? 'diff-over' : ''}">${escapeHtml(s.pm25)}</td>
            <td data-label="AQI"><strong>${escapeHtml(s.aqi)}</strong>${limitTag}</td>
            <td data-label="Status"><span class="badge ${categoryClass(s.status)}">${escapeHtml(s.status)}</span></td>
            <td data-label="Actions" class="action-cell">
                <button type="button" class="btn btn-glass btn-small" data-action="inspect" data-id="${idSafe}">Inspect</button>
                <button type="button" class="btn btn-glass btn-small" data-action="trends" data-id="${idSafe}">Trends</button>
                ${delBtn}
            </td>
        `;
        tbody.appendChild(tr);
    });
}

function applyReportPreferences(data) {
    if (!data) return;
    const threshold = Number(userSettings.alertThreshold || 150);
    const profile = HEALTH_PROFILE_META[userSettings.healthProfile] || HEALTH_PROFILE_META.general;
    const userOverCount = stationsCache.filter(s => {
        const v = parseInt(s.aqi);
        return !isNaN(v) && v > threshold;
    }).length;

    const aboveEl = document.getElementById('kpiAboveSafe');
    if (aboveEl && data.cleanest && data.worst) {
        aboveEl.textContent = `${data.aboveSafe} above CPCB (100) • ${userOverCount} above your limit (${threshold})`;
    }

    const adviceEl = document.getElementById('heroHealthAdvice');
    if (adviceEl && data.advisory) {
        const avg = data.cityAverage != null ? Number(data.cityAverage) : null;
        if (avg !== null && userSettings.healthProfile !== 'general' && avg > profile.safeCap) {
            adviceEl.textContent = `[${profile.label}] Exceeds your AQI ${profile.safeCap} comfort limit — ${data.advisory}`;
        } else {
            adviceEl.textContent = data.advisory;
        }
    }
}

async function loadReport() {
    const params = currentCityFilter && currentCityFilter !== 'ALL' ? { city: currentCityFilter } : {};
    let data;
    try {
        data = await apiPost('/api/report', params, createSupersedingSignal('report'));
    } catch (err) {
        if (err && err.name === 'AbortError') return false;
        throw err;
    }
    lastReportData = data;
    const stations = data.stations || [];
    availableCitiesCache = data.cities || [];
    citySummariesCache = data.citySummaries || [];

    stationsCache = stations.map(s => ({
        id: String(s.id),
        place: s.place,
        city: s.city,
        pm10: s.pm10 === null || s.pm10 === undefined ? 'N/A' : Number(s.pm10).toFixed(1),
        pm25: s.pm25 === null || s.pm25 === undefined ? 'N/A' : Number(s.pm25).toFixed(1),
        aqi: s.aqi === null || s.aqi === undefined ? 'N/A' : String(s.aqi),
        status: s.status
    }));

    const scopeLabel = currentCityFilter === 'ALL' ? 'All Cities' : currentCityFilter;
    const gaugeLabel = document.getElementById('heroGaugeLabel');
    if (gaugeLabel) gaugeLabel.textContent = `${scopeLabel} Average AQI`;
    const chartTitle = document.getElementById('cityChartTitle');
    const chartHint = document.getElementById('cityChartHint');
    if (chartTitle && chartHint) {
        if (currentCityFilter === 'ALL' && citySummariesCache.length > 1) {
            chartTitle.textContent = 'Indian Cities Average AQI Comparison';
            chartHint.textContent = 'Tap a city bar to drill down into its localities';
        } else {
            chartTitle.textContent = `${scopeLabel} Localities AQI Comparison`;
            chartHint.textContent = 'Tap a station bar to inspect its safe limits & health plan';
        }
    }
    const syncBtn = document.getElementById('syncLiveAllBtn');
    if (syncBtn) syncBtn.textContent = `Sync Live AQI (${scopeLabel})`;

    if (data.cityAverage !== null && data.cityAverage !== undefined) {
        const avg = Number(data.cityAverage);
        const cat = data.cityCategory;
        const count = data.validCount;
        document.getElementById('kpiCityAqi').textContent = avg.toFixed(2);
        document.getElementById('kpiCityCat').innerHTML =
            `<span class="badge ${categoryClass(cat)}">${escapeHtml(cat)}</span> (${escapeHtml(count)} valid places)`;
        document.getElementById('heroAqiVal').textContent = Math.round(avg);
        const hb = document.getElementById('heroAqiBadge');
        hb.textContent = `${cat} (${avg.toFixed(1)})`;
        hb.className = `badge ${categoryClass(cat)}`;

        const riskEl = document.getElementById('kpiRiskTier');
        if (riskEl) {
            const band = AQI_ADVICE_BANDS.find(b => avg <= b.max) || AQI_ADVICE_BANDS[AQI_ADVICE_BANDS.length - 1];
            riskEl.textContent = `Tier ${band.tier}/6 • ${cat}`;
        }

        const ring = document.getElementById('heroRingProgress');
        const circumference = 414.7;
        const ratio = Math.min(1, Math.max(0.05, avg / 600));
        ring.style.strokeDashoffset = (circumference * (1 - ratio)).toFixed(1);
        ring.style.stroke = aqiColorHex(avg);
    }

    if (data.cleanest && data.worst) {
        document.getElementById('heroCleanest').textContent = `${data.cleanest.name} (${data.cleanest.aqi})`;
        document.getElementById('heroWorst').textContent = `${data.worst.name} (${data.worst.aqi})`;
    }

    applyReportPreferences(data);

    const threshold = Number(userSettings.alertThreshold || 150);
    if (!hasShownThresholdAlert && data.cityAverage != null && Math.round(Number(data.cityAverage)) > threshold) {
        hasShownThresholdAlert = true;
        showToast(`Alert: ${scopeLabel} Avg AQI (${Math.round(Number(data.cityAverage))}) exceeds your ${threshold} threshold.`, true);
    }

    document.getElementById('kpiStationCount').textContent = stationsCache.length;
    updateCity3DShowcase(currentCityFilter, null, data.cityAverage, data.cityCategory);
    renderCityPills();
    renderAQITable();
    renderCityBarChart();
    populateStationDropdowns();
    return true;
}

function populateStationDropdowns() {
    const selects = [
        document.getElementById('detailStationSelect'),
        document.getElementById('historyStationSelect'),
        document.getElementById('aqiStationSelect')
    ];
    selects.forEach(sel => {
        const prev = sel.value;
        sel.innerHTML = '';
        stationsCache.forEach(s => {
            const opt = document.createElement('option');
            opt.value = s.id;
            opt.textContent = `[${s.id}] ${s.place} (${s.city})`;
            sel.appendChild(opt);
        });
        if (prev && stationsCache.some(s => s.id === prev)) sel.value = prev;
    });
}

function inspectStation(id) {
    document.getElementById('detailStationSelect').value = id;
    loadDetail(id, false, true);
    scrollToSection('detailTab');
}

function viewHistoryFor(id) {
    document.getElementById('historyStationSelect').value = id;
    loadApiPastHistory();
    loadStationHistory(id);
    scrollToSection('historyTab');
}

async function loadDetail(targetId = null, fillEditForm = false, focusShowcase = false) {
    const id = targetId || document.getElementById('detailStationSelect').value;
    if (!id) return;

    const signalKey = fillEditForm ? 'detailEdit' : 'detail';
    let data;
    try {
        data = await apiPost('/api/detail', { id }, createSupersedingSignal(signalKey));
    } catch (err) {
        if (err && err.name === 'AbortError') return;
        throw err;
    }

    if (!fillEditForm) {
        document.getElementById('detailTableBody').innerHTML = '';
        document.getElementById('detailFooter').textContent = '';
    }

    if (!data.found) {
        if (fillEditForm) {
            document.getElementById('aqiModeSelect').value = 'add-aqi';
            document.getElementById('aqiDate').value = todayDDMMYYYY();
            document.getElementById('aqiHours').value = 24;
            for (let i = 0; i < 8; i++) document.getElementById('p' + i).value = -1;
        } else {
            document.getElementById('detailMeta').textContent = data.error || 'Station or AQI reading not found.';
            const hb = document.getElementById('detailHeaderBadge');
            hb.textContent = 'Insufficient Data';
            hb.className = `badge ${categoryClass('Insufficient')}`;
            updateHealthActionCards(-1, 'NONE', '');
        }
        return;
    }

    if (fillEditForm) {
        document.getElementById('aqiModeSelect').value = 'edit-aqi';
        document.getElementById('aqiDate').value = data.date;
        document.getElementById('aqiHours').value = data.hours;
        (data.pollutants || []).forEach((p, idx) => {
            const input = document.getElementById('p' + idx);
            if (input) input.value = (p.value === null || p.value === undefined) ? -1 : p.value;
        });
        return;
    }

    document.getElementById('detailMeta').textContent =
        `Locality: ${data.station.place}, ${data.station.city}  |  Last Reading: ${data.date}  |  Valid Sensor Hours: ${data.hours}/24`;

    const chartRows = [];
    let pm25Val = NaN, pm10Val = NaN;
    for (const p of (data.pollutants || [])) {
        const hasVal = (p.value !== null && p.value !== undefined);
        const val = hasVal ? Number(p.value) : NaN;
        if (p.name === 'PM2.5' && !isNaN(val)) pm25Val = val;
        if (p.name === 'PM10' && !isNaN(val)) pm10Val = val;
        const lim = Number(p.limit);
        const rawPct = (!isNaN(val) && lim > 0) ? Math.round((val / lim) * 100) : 0;
        const barPct = Math.min(100, rawPct);
        const over = (!isNaN(val) && val > lim);
        const barCls = over ? 'bar-over' : (rawPct > 75 ? 'bar-warn' : 'bar-safe');
        const diffStr = hasVal ? (p.diff >= 0 ? `+${Number(p.diff).toFixed(2)}` : Number(p.diff).toFixed(2)) : 'N/A';
        const diffCls = diffStr.startsWith('+') ? 'diff-over' : (diffStr.startsWith('-') ? 'diff-safe' : '');

        chartRows.push({ name: p.name, pct: rawPct, over });

        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td data-label="Pollutant"><strong>${escapeHtml(p.name)}</strong> <span class="hint">(${p.name === 'CO' ? 'mg/m³' : 'µg/m³'})</span></td>
            <td data-label="Reading">${hasVal ? val.toFixed(2) : 'N/A'}</td>
            <td data-label="Safe Lim">${lim.toFixed(1)}</td>
            <td data-label="Load"><div class="bar-track"><div class="bar-fill ${barCls}" style="width:${barPct}%"></div></div></td>
            <td data-label="Diff (+/-)" class="${diffCls}">${escapeHtml(diffStr)}</td>
            <td data-label="Sub-Idx"><strong>${p.subIndex === null || p.subIndex === undefined ? 'N/A' : escapeHtml(p.subIndex)}</strong></td>
        `;
        document.getElementById('detailTableBody').appendChild(tr);
    }
    const expRow = document.getElementById('exposureInsightsRow');
    if (expRow) {
        if (!isNaN(pm25Val) || !isNaN(pm10Val)) {
            expRow.classList.remove('hidden');
            const cigEl = document.getElementById('expCigVal');
            const who25El = document.getElementById('expWhoPm25');
            const who10El = document.getElementById('expWhoPm10');
            if (cigEl) cigEl.textContent = !isNaN(pm25Val) ? ('~' + (pm25Val / 22).toFixed(1) + ' cig/day') : 'N/A';
            if (who25El) who25El.textContent = !isNaN(pm25Val) ? (pm25Val <= 15 ? ('Within WHO (' + (pm25Val / 15).toFixed(1) + 'x)') : ((pm25Val / 15).toFixed(1) + 'x WHO limit')) : 'N/A';
            if (who10El) who10El.textContent = !isNaN(pm10Val) ? (pm10Val <= 45 ? ('Within WHO (' + (pm10Val / 45).toFixed(1) + 'x)') : ((pm10Val / 45).toFixed(1) + 'x WHO limit')) : 'N/A';
        } else {
            expRow.classList.add('hidden');
        }
    }

    const finalAqi = data.finalAqi;
    const finalCat = data.category || 'Insufficient';
    const culprit = data.culprit || 'NONE';
    const cAdvisory = data.advisory || '';

    if (finalAqi >= 0) {
        document.getElementById('detailFooter').textContent =
            `Final AQI: ${finalAqi} (${finalCat}) | Culprit Pollutant: ${culprit} | Risk Tier: ${data.riskTier}/6`;
    } else {
        document.getElementById('detailFooter').textContent = 'Final AQI: INSUFFICIENT DATA';
    }

    const hb = document.getElementById('detailHeaderBadge');
    hb.textContent = finalAqi >= 0 ? `AQI ${finalAqi} • ${finalCat}` : 'Insufficient Data';
    hb.className = `badge ${categoryClass(finalCat)}`;
    updateHealthActionCards(finalAqi, culprit, cAdvisory, data.riskTier);
    if (focusShowcase && data.station) {
        updateCity3DShowcase(data.station.city, data.station.place, finalAqi, finalCat);
    }
    if (chartRows.length > 0) renderPollutantBarChart(chartRows);
}

function renderAlertsTable() {
    const tbody = document.getElementById('alertsTableBody');
    if (!tbody) return;

    const searchEl = document.getElementById('alertSearch');
    const statusEl = document.getElementById('alertStatusFilter');
    const countEl = document.getElementById('alertsFilterCount');
    const q = (searchEl ? searchEl.value : '').toLowerCase().trim();
    const stFilter = statusEl ? statusEl.value : 'ALL';

    const filtered = alertsCache.filter(a => {
        const matchesText = !q || String(a.industryId).includes(q) ||
            (a.name || '').toLowerCase().includes(q) || (a.date || '').toLowerCase().includes(q);
        const matchesStatus = (stFilter === 'ALL') || (a.status === stFilter);
        return matchesText && matchesStatus;
    });

    tbody.innerHTML = '';
    if (countEl) {
        countEl.textContent = filtered.length === alertsCache.length
            ? `Showing ${filtered.length} audit record(s)`
            : `Showing ${filtered.length} of ${alertsCache.length} audit record(s)`;
    }

    if (filtered.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:#94a3b8;">No matching audit records found.</td></tr>';
        return;
    }

    for (const a of filtered) {
        const isViol = a.status === 'VIOLATION';
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td data-label="ID">${escapeHtml(a.industryId)}</td>
            <td data-label="Industry"><strong>${escapeHtml(a.name)}</strong></td>
            <td data-label="Audit Date">${escapeHtml(a.date)}</td>
            <td data-label="Status"><span class="badge ${isViol ? 'cat-verypoor' : 'cat-good'}">${escapeHtml(a.status)}</span></td>
            <td data-label="Excess" class="${isViol ? 'diff-over' : 'diff-safe'}">${isViol ? '+' + Number(a.excess).toFixed(2) : '0.00'}</td>
            <td data-label="Penalty"><strong>₹${Number(a.penalty).toFixed(2)}</strong></td>
        `;
        tbody.appendChild(tr);
    }
}

async function loadAlerts() {
    const tbody = document.getElementById('alertsTableBody');
    if (!tbody) return;
    const data = await apiPost('/api/alerts');
    alertsCache = data.alerts || [];
    renderAlertsTable();

    const violEl = document.getElementById('kpiViolations');
    const penSubEl = document.getElementById('kpiTotalPenalty');
    const totalEl = document.getElementById('kpiTotalAudits');
    const clearEl = document.getElementById('kpiClearAudits');
    const penAmtEl = document.getElementById('kpiPenaltyAmount');

    const violCount = Number(data.violations || 0);
    const totalPenalty = Number(data.totalPenalty || 0);
    const clearCount = Math.max(0, alertsCache.length - violCount);

    if (totalEl) totalEl.textContent = alertsCache.length;
    if (clearEl) clearEl.textContent = `${clearCount} within safe limits (CLEAR)`;
    if (violEl) violEl.textContent = violCount;
    if (penAmtEl) penAmtEl.textContent = `₹${totalPenalty.toFixed(0)}`;
    if (penSubEl) penSubEl.textContent = `Total Simulated Penalty: ₹${totalPenalty.toFixed(2)}`;
}

/* Loads registered industries into both the Audit dropdown and Edit Industry form */
async function loadIndustries() {
    if (!isOfficialActive()) return;
    if (!document.getElementById('auditIndSelect') && !document.getElementById('editIndSelect')) return;
    const data = await apiPost('/api/industries');
    industriesCache = data.industries || [];

    const selects = [
        document.getElementById('auditIndSelect'),
        document.getElementById('editIndSelect')
    ];
    selects.forEach(sel => {
        if (!sel) return;
        const prev = sel.value;
        sel.innerHTML = '';
        industriesCache.forEach(ind => {
            const opt = document.createElement('option');
            opt.value = ind.id;
            opt.textContent = `[${ind.id}] ${ind.name}`;
            sel.appendChild(opt);
        });
        if (prev && industriesCache.some(i => String(i.id) === String(prev))) sel.value = prev;
    });
    populateEditIndustryForm();
}

function populateEditIndustryForm() {
    const sel = document.getElementById('editIndSelect');
    if (!sel) return;
    const ind = industriesCache.find(i => String(i.id) === String(sel.value));
    if (!ind) return;
    document.getElementById('editIndName').value = ind.name || '';
    document.getElementById('editIndZone').value = ind.zone || '';
    document.getElementById('editIndRate').value = ind.penaltyRate ?? 500;
    const lims = ind.limits || [100, 60, 80, 80, 2];
    for (let i = 0; i < 5; i++) {
        document.getElementById('el' + i).value = lims[i] ?? 100;
    }
}

async function deleteStation(id) {
    if (!isOfficialActive()) return;
    const st = stationsCache.find(s => s.id === String(id));
    const label = st ? `${st.place} (#${id})` : `#${id}`;
    if (!confirm(`Delete station ${label} and all its AQI history from .DAT files?`)) return;

    await submitOfficialAction({
        endpoint: '/api/delete-station',
        payload: { id },
        successMessage: out => ({ text: `Deleted station ${label} (${out.removedHistory || 0} AQI records removed).`, isError: false }),
        errorFallback: 'Could not delete station.',
        onSuccess: async () => {
            await loadReport();
            if (stationsCache.length === 0 && currentCityFilter !== 'ALL') {
                currentCityFilter = 'ALL';
                await loadReport();
            }
            if (stationsCache.length > 0) {
                await loadDetail(stationsCache[0].id);
                await loadStationHistory(stationsCache[0].id);
                loadApiPastHistory();
            }
        }
    });
}

async function deleteSelectedIndustry() {
    if (!isOfficialActive()) return;
    const sel = document.getElementById('editIndSelect');
    const id = sel ? sel.value : '';
    if (!id) { showToast('No industrial unit selected.', true); return; }
    const ind = industriesCache.find(i => String(i.id) === String(id));
    const label = ind ? `${ind.name} (#${id})` : `#${id}`;
    if (!confirm(`Delete industrial unit ${label} and all its audit logs from .DAT files?`)) return;

    await submitOfficialAction({
        endpoint: '/api/delete-industry',
        payload: { id },
        successMessage: out => ({ text: `Deleted ${label} (${out.removedAudits || 0} audit records removed).`, isError: false }),
        errorFallback: 'Could not delete industrial unit.',
        onSuccess: async () => {
            await loadIndustries();
            await loadAlerts();
        }
    });
}

function setOfficialMode(enabled) {
    document.querySelectorAll('.official-only').forEach(el => {
        el.classList.toggle('hidden', !enabled);
        if (enabled && el.classList.contains('reveal')) el.classList.add('revealed');
    });
    const loginBtn = document.getElementById('loginOpenBtn');
    const logoutBtn = document.getElementById('logoutBtn');
    if (loginBtn) loginBtn.classList.toggle('hidden', enabled);
    if (logoutBtn) logoutBtn.classList.toggle('hidden', !enabled);

    const badge = document.getElementById('roleBadge');
    if (badge) {
        badge.textContent = enabled ? 'Official' : 'Public';
        badge.className = 'badge ' + (enabled ? 'badge-official' : 'badge-public');
    }
    if (document.getElementById('aqiTableBody')) renderAQITable();
    if (!enabled && document.getElementById('homeTab')) scrollToSection('homeTab');
}

/* Responsive Mobile/Tablet Hamburger Navigation Drawer */
function initMobileNav() {
    const toggleBtn = document.getElementById('navToggleBtn');
    const navLinks = document.getElementById('topNavLinks');
    if (!toggleBtn || !navLinks) return;

    const closeDrawer = () => {
        navLinks.classList.remove('open');
        toggleBtn.setAttribute('aria-expanded', 'false');
    };

    toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = navLinks.classList.toggle('open');
        toggleBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });

    navLinks.querySelectorAll('.nav-link').forEach(link => {
        link.addEventListener('click', closeDrawer);
    });

    document.addEventListener('click', (e) => {
        if (navLinks.classList.contains('open') && !navLinks.contains(e.target) && e.target !== toggleBtn) {
            closeDrawer();
        }
    });
}

/* ---------------- SHARED OFFICIAL MUTATION & EVENT WIRING ---------------- */
async function submitOfficialAction({ endpoint, payload, successMessage, errorFallback, onSuccess }) {
    const out = await apiPost(endpoint, payload);
    if (!out || !out.ok) {
        showToast(out?.error || errorFallback, true);
        return null;
    }
    if (typeof successMessage === 'function') {
        const msgInfo = successMessage(out);
        showToast(msgInfo.text, Boolean(msgInfo.isError));
    } else if (successMessage) {
        showToast(successMessage);
    }
    if (onSuccess) await onSuccess(out);
    return out;
}

function bindSharedAuthEvents() {
    const loginOpenBtn = document.getElementById('loginOpenBtn');
    const loginCancelBtn = document.getElementById('loginCancelBtn');
    const logoutBtn = document.getElementById('logoutBtn');
    const loginForm = document.getElementById('loginForm');

    if (loginOpenBtn) {
        loginOpenBtn.onclick = () => {
            document.getElementById('loginModal').classList.remove('hidden');
            document.getElementById('loginPassword').focus();
        };
    }
    if (loginCancelBtn) {
        loginCancelBtn.onclick = () => document.getElementById('loginModal').classList.add('hidden');
    }
    if (logoutBtn) {
        logoutBtn.onclick = async () => {
            await apiPost('/api/logout');
            officialSessionToken = null;
            officialAuthenticated = false;
            setOfficialMode(false);
            showToast('Logged out to Public Citizen Mode.');
        };
    }
    if (loginForm) {
        loginForm.addEventListener('submit', async e => {
            e.preventDefault();
            const pass = document.getElementById('loginPassword').value.trim();
            const res = await apiPost('/api/login', { pass });
            document.getElementById('loginModal').classList.add('hidden');
            document.getElementById('loginPassword').value = '';

            if (res && res.ok && res.token) {
                officialSessionToken = res.token;
                officialAuthenticated = true;
                setOfficialMode(true);
                await loadIndustries();
                const aqiSel = document.getElementById('aqiStationSelect');
                if (aqiSel && stationsCache.length > 0) loadDetail(aqiSel.value, true);
                showToast('Official Login verified by C backend! Official controls unlocked.');
            } else {
                showToast(res?.error || 'Wrong password! Staying in Public Mode.', true);
            }
        });
    }
}

function bindDashboardEvents() {
    document.getElementById('cityFilter')?.addEventListener('change', e => selectCity(e.target.value));
    document.getElementById('stationSearch')?.addEventListener('input', renderAQITable);
    document.getElementById('categoryFilter')?.addEventListener('change', renderAQITable);
    document.getElementById('aqiStationSelect')?.addEventListener('change', e => loadDetail(e.target.value, true));
    document.getElementById('detailStationSelect')?.addEventListener('change', () => loadDetail(null, false, true));
    document.getElementById('historyStationSelect')?.addEventListener('change', (e) => {
        loadApiPastHistory();
        loadStationHistory(e.target.value);
    });

    document.getElementById('alertSearch')?.addEventListener('input', renderAlertsTable);
    document.getElementById('alertStatusFilter')?.addEventListener('change', renderAlertsTable);

    const aqiTableBodyEl = document.getElementById('aqiTableBody');
    if (aqiTableBodyEl) {
        aqiTableBodyEl.addEventListener('click', e => {
            const btn = e.target.closest('button[data-action][data-id]');
            if (!btn) return;
            const id = btn.dataset.id;
            if (btn.dataset.action === 'inspect') inspectStation(id);
            else if (btn.dataset.action === 'trends') viewHistoryFor(id);
            else if (btn.dataset.action === 'delete') deleteStation(id);
        });
    }

    document.querySelectorAll('#historyDaysGroup .seg-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('#historyDaysGroup .seg-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            currentHistoryDays = parseInt(btn.dataset.days);
            loadApiPastHistory();
        });
    });

    document.querySelectorAll('#historyMetricGroup .seg-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('#historyMetricGroup .seg-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            currentHistoryMetric = btn.dataset.metric;
            renderHistoryLineChart();
        });
    });

    document.getElementById('aqiForm')?.addEventListener('submit', async e => {
        e.preventDefault();
        const mode = document.getElementById('aqiModeSelect').value;
        const payload = {
            id: document.getElementById('aqiStationSelect').value,
            date: document.getElementById('aqiDate').value,
            hours: document.getElementById('aqiHours').value
        };
        for (let i = 0; i < 8; i++) payload['p' + i] = document.getElementById('p' + i).value;
        await submitOfficialAction({
            endpoint: '/api/' + mode,
            payload,
            successMessage: 'AQI saved & recalculated inside AQI_DATA.DAT via C!',
            errorFallback: 'Could not update AQI. Open the C Console below.',
            onSuccess: async () => {
                await loadReport();
                await loadDetail();
                await loadStationHistory();
            }
        });
    });

    document.getElementById('stationForm')?.addEventListener('submit', async e => {
        e.preventDefault();
        await submitOfficialAction({
            endpoint: '/api/add-station',
            payload: {
                id: document.getElementById('stId').value,
                name: document.getElementById('stName').value,
                city: document.getElementById('stCity').value
            },
            successMessage: 'New station saved in STATIONS.DAT!',
            errorFallback: 'Could not add station.',
            onSuccess: async () => {
                e.target.reset();
                document.getElementById('stCity').value = currentCityFilter !== 'ALL' ? currentCityFilter : 'Mumbai';
                await loadReport();
            }
        });
    });

    document.getElementById('industryForm')?.addEventListener('submit', async e => {
        e.preventDefault();
        const payload = {
            id: document.getElementById('indId').value,
            name: document.getElementById('indName').value,
            zone: document.getElementById('indZone').value,
            rate: document.getElementById('indRate').value
        };
        for (let i = 0; i < 5; i++) payload['l' + i] = document.getElementById('l' + i).value;
        await submitOfficialAction({
            endpoint: '/api/add-industry',
            payload,
            successMessage: 'Industrial unit saved to INDUSTRY.DAT!',
            errorFallback: 'Could not add industry.',
            onSuccess: async () => {
                e.target.reset();
                await loadIndustries();
            }
        });
    });

    document.getElementById('editIndSelect')?.addEventListener('change', populateEditIndustryForm);

    document.getElementById('editIndustryForm')?.addEventListener('submit', async e => {
        e.preventDefault();
        const payload = {
            id: document.getElementById('editIndSelect').value,
            name: document.getElementById('editIndName').value,
            zone: document.getElementById('editIndZone').value,
            rate: document.getElementById('editIndRate').value
        };
        for (let i = 0; i < 5; i++) payload['l' + i] = document.getElementById('el' + i).value;
        await submitOfficialAction({
            endpoint: '/api/edit-industry',
            payload,
            successMessage: 'Industrial unit limits updated in INDUSTRY.DAT!',
            errorFallback: 'Could not update industry.',
            onSuccess: loadIndustries
        });
    });

    document.getElementById('auditForm')?.addEventListener('submit', async e => {
        e.preventDefault();
        const payload = {
            id: document.getElementById('auditIndSelect').value,
            date: document.getElementById('auditDate').value
        };
        for (let i = 0; i < 5; i++) payload['m' + i] = document.getElementById('m' + i).value;
        await submitOfficialAction({
            endpoint: '/api/audit',
            payload,
            successMessage: out => out.violation
                ? { text: 'Audit logged: EMISSION VIOLATION DETECTED!', isError: true }
                : { text: 'Audit logged: CLEAR (Within limits).', isError: false },
            errorFallback: 'Audit failed.',
            onSuccess: loadAlerts
        });
    });
}

async function restoreOfficialSession() {
    try {
        const res = await fetch('/api/session', { method: 'POST' });
        const data = await res.json();
        officialAuthenticated = Boolean(data && data.authenticated);
        if (officialAuthenticated) {
            setOfficialMode(true);
            await loadIndustries();
        }
    } catch (_) {}
}

/* ---------------- SHARED SETTINGS DRAWER & PERSONALIZATION ---------------- */
function scheduleAutoRefresh() {
    if (autoRefreshTimerId !== null) {
        clearInterval(autoRefreshTimerId);
        autoRefreshTimerId = null;
    }
    const mins = Number(userSettings.autoRefreshMin || 0);
    if (mins <= 0) return;

    autoRefreshTimerId = setInterval(async () => {
        try {
            if (document.getElementById('aqiTableBody')) {
                await loadReport();
                await loadDetail();
            } else if (document.getElementById('alertsTableBody')) {
                await loadAlerts();
            }
        } catch (_) {}
    }, mins * 60 * 1000);
}

function populateSettingsCityOptions() {
    const sel = document.getElementById('setDefaultCity');
    if (!sel) return;
    const baseCities = availableCitiesCache.length > 0
        ? availableCitiesCache
        : ['Mumbai', 'Delhi', 'Bengaluru', 'Pune', 'Chennai', 'Hyderabad'];
    const prev = userSettings.defaultCity || 'ALL';
    sel.innerHTML = '<option value="ALL">All Cities (Default)</option>';
    baseCities.forEach(city => {
        const opt = document.createElement('option');
        opt.value = city;
        opt.textContent = city;
        sel.appendChild(opt);
    });
    sel.value = baseCities.includes(prev) ? prev : 'ALL';
}

function syncSettingsDrawerInputs() {
    document.querySelectorAll('#settingsThemeChips .theme-chip').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.theme === userSettings.theme);
    });
    const bgEl = document.getElementById('setBgStyle');
    if (bgEl) bgEl.value = userSettings.bgStyle || 'auto';
    populateSettingsCityOptions();
    const profEl = document.getElementById('setHealthProfile');
    if (profEl) profEl.value = userSettings.healthProfile || 'general';
    const threshEl = document.getElementById('setAlertThreshold');
    if (threshEl) threshEl.value = String(userSettings.alertThreshold || 150);
    const smokeEl = document.getElementById('setSmokeToggle');
    if (smokeEl) smokeEl.checked = Boolean(userSettings.smoke);
    const trailEl = document.getElementById('setSmokeTrailToggle');
    if (trailEl) trailEl.checked = userSettings.smokeTrail !== false;
    const dustEl = document.getElementById('setDustToggle');
    if (dustEl) dustEl.checked = userSettings.dustTrail !== false;
    document.querySelectorAll('#setSmokeColors .smoke-color-chip').forEach(btn => {
        const active = Array.isArray(userSettings.smokeColors) && userSettings.smokeColors.includes(btn.dataset.color);
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    const showEl = document.getElementById('setShowcaseToggle');
    if (showEl) showEl.checked = userSettings.showcase3d !== false;
    const compactEl = document.getElementById('setCompactToggle');
    if (compactEl) compactEl.checked = Boolean(userSettings.compact);
    const refreshEl = document.getElementById('setAutoRefresh');
    if (refreshEl) refreshEl.value = String(userSettings.autoRefreshMin || 0);
}

function ensureSettingsDrawer() {
    if (!document.getElementById('statusToast')) {
        const toast = document.createElement('div');
        toast.id = 'statusToast';
        toast.className = 'toast hidden';
        document.body.appendChild(toast);
    }
    if (document.getElementById('settingsOverlay')) return;

    const overlay = document.createElement('div');
    overlay.id = 'settingsOverlay';
    overlay.className = 'settings-overlay hidden';
    overlay.innerHTML = `
        <aside class="settings-drawer" role="dialog" aria-modal="true" aria-labelledby="settingsTitle">
            <div class="settings-head">
                <h2 id="settingsTitle">Customize Dashboard</h2>
                <button type="button" id="settingsCloseBtn" class="btn btn-glass btn-sm" aria-label="Close settings">&times;</button>
            </div>
            <div class="settings-body">
                <div class="settings-group">
                    <span class="settings-group-title">Visual Theme</span>
                    <div id="settingsThemeChips" class="theme-chips">
                        <button type="button" class="theme-chip" data-theme="midnight">Midnight Slate</button>
                        <button type="button" class="theme-chip" data-theme="ocean">Deep Ocean Blue</button>
                        <button type="button" class="theme-chip" data-theme="contrast">High Contrast</button>
                        <button type="button" class="theme-chip" data-theme="light">Daylight Light</button>
                    </div>
                </div>

                <div class="settings-group">
                    <label>Background Color
                        <select id="setBgStyle">
                            <option value="auto">Theme Default</option>
                            <option value="cobalt">Cobalt Blue (Vibrant)</option>
                            <option value="ocean">Deep Ocean Blue</option>
                            <option value="midnight">Midnight Slate</option>
                            <option value="obsidian">Obsidian Black</option>
                            <option value="sky">Soft Sky Daylight</option>
                        </select>
                    </label>
                </div>

                <div class="settings-group">
                    <label>Default Startup City
                        <select id="setDefaultCity"></select>
                    </label>
                </div>

                <div class="settings-group">
                    <label>Personal Health Profile
                        <select id="setHealthProfile">
                            <option value="general">General Citizen (CPCB &le; 100)</option>
                            <option value="asthma">Asthma / Cardiac Care (&le; 50)</option>
                            <option value="kids">Kids &amp; Schools (&le; 100)</option>
                            <option value="senior">Senior / Elderly Care (&le; 50)</option>
                            <option value="athlete">Outdoor Runner / Athlete (&le; 100)</option>
                        </select>
                    </label>
                </div>

                <div class="settings-group">
                    <label>Custom AQI Alert Threshold
                        <select id="setAlertThreshold">
                            <option value="100">Strict — Flag above AQI 100</option>
                            <option value="150">Balanced — Flag above AQI 150</option>
                            <option value="200">Moderate — Flag above AQI 200</option>
                            <option value="300">High Alert — Flag above AQI 300</option>
                        </select>
                    </label>
                </div>

                <div class="settings-group">
                    <span class="settings-group-title">Display &amp; Live Sync</span>
                    <label class="toggle-row">
                        <span>3D Mumbai City Backdrop</span>
                        <input type="checkbox" id="setSmokeToggle">
                    </label>
                    <label class="toggle-row">
                        <span>Interactive Smoke Tracker</span>
                        <input type="checkbox" id="setSmokeTrailToggle">
                    </label>
                    <label class="toggle-row">
                        <span>Atmospheric Dust Particles</span>
                        <input type="checkbox" id="setDustToggle">
                    </label>
                    <div class="mt-8">
                        <span class="hint" style="display:block;margin-bottom:4px;">Smoke Tracker Colors (select multiple)</span>
                        <div id="setSmokeColors" class="smoke-color-chips" role="group" aria-label="Select multiple smoke tracker colors">
                            <button type="button" class="smoke-color-chip" data-color="cyan"><span class="color-dot" style="background:#38bdf8;color:#38bdf8"></span>Cyan</button>
                            <button type="button" class="smoke-color-chip" data-color="violet"><span class="color-dot" style="background:#a855f7;color:#a855f7"></span>Violet</button>
                            <button type="button" class="smoke-color-chip" data-color="emerald"><span class="color-dot" style="background:#22c55e;color:#22c55e"></span>Emerald</button>
                            <button type="button" class="smoke-color-chip" data-color="amber"><span class="color-dot" style="background:#f59e0b;color:#f59e0b"></span>Amber</button>
                            <button type="button" class="smoke-color-chip" data-color="coral"><span class="color-dot" style="background:#f43f5e;color:#f43f5e"></span>Coral</button>
                            <button type="button" class="smoke-color-chip" data-color="slate"><span class="color-dot" style="background:#94a3b8;color:#94a3b8"></span>Slate</button>
                        </div>
                    </div>
                    <label class="toggle-row">
                        <span>3D City Cinematic Showcase</span>
                        <input type="checkbox" id="setShowcaseToggle">
                    </label>
                    <label class="toggle-row">
                        <span>Compact Table &amp; Card Density</span>
                        <input type="checkbox" id="setCompactToggle">
                    </label>
                    <label>Auto-Refresh Readings
                        <select id="setAutoRefresh">
                            <option value="0">Off (Manual refresh)</option>
                            <option value="1">Every 1 minute</option>
                            <option value="5">Every 5 minutes</option>
                            <option value="15">Every 15 minutes</option>
                        </select>
                    </label>
                </div>
            </div>
            <div class="settings-foot">
                <button type="button" id="settingsResetBtn" class="btn btn-glass btn-sm">Reset Defaults</button>
                <button type="button" id="settingsDoneBtn" class="btn btn-primary btn-sm">Done</button>
            </div>
        </aside>
    `;
    document.body.appendChild(overlay);
}

function initSettingsDrawer() {
    const openBtn = document.getElementById('settingsOpenBtn');
    if (!openBtn) return;
    ensureSettingsDrawer();
    syncSettingsDrawerInputs();
    scheduleAutoRefresh();

    const overlay = document.getElementById('settingsOverlay');
    const closeDrawer = () => {
        overlay.classList.add('hidden');
        openBtn.setAttribute('aria-expanded', 'false');
    };

    openBtn.addEventListener('click', () => {
        syncSettingsDrawerInputs();
        overlay.classList.remove('hidden');
        openBtn.setAttribute('aria-expanded', 'true');
    });
    document.getElementById('settingsCloseBtn').addEventListener('click', closeDrawer);
    document.getElementById('settingsDoneBtn').addEventListener('click', closeDrawer);
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeDrawer();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !overlay.classList.contains('hidden')) closeDrawer();
    });

    document.getElementById('settingsThemeChips').addEventListener('click', (e) => {
        const chip = e.target.closest('.theme-chip[data-theme]');
        if (!chip) return;
        userSettings.theme = chip.dataset.theme;
        userSettings.bgStyle = 'auto';
        saveUserSettings();
        applyUserSettings();
        syncSettingsDrawerInputs();
        refreshActiveCharts();
    });

    document.getElementById('setBgStyle').addEventListener('change', (e) => {
        userSettings.bgStyle = e.target.value || 'auto';
        saveUserSettings();
        applyUserSettings();
        refreshActiveCharts();
    });

    document.getElementById('setDefaultCity').addEventListener('change', (e) => {
        userSettings.defaultCity = e.target.value || 'ALL';
        saveUserSettings();
        if (document.getElementById('aqiTableBody')) {
            selectCity(userSettings.defaultCity);
        }
    });

    document.getElementById('setHealthProfile').addEventListener('change', (e) => {
        userSettings.healthProfile = e.target.value || 'general';
        saveUserSettings();
        applyReportPreferences(lastReportData);
        if (lastDetailState) {
            updateHealthActionCards(lastDetailState.aqi, lastDetailState.culprit, lastDetailState.cAdvisory, lastDetailState.riskTier);
        }
    });

    document.getElementById('setAlertThreshold').addEventListener('change', (e) => {
        userSettings.alertThreshold = parseInt(e.target.value) || 150;
        hasShownThresholdAlert = false;
        saveUserSettings();
        applyReportPreferences(lastReportData);
        renderAQITable();
    });

    document.getElementById('setSmokeToggle').addEventListener('change', (e) => {
        userSettings.smoke = Boolean(e.target.checked);
        saveUserSettings();
        applyUserSettings();
    });

    document.getElementById('setSmokeTrailToggle').addEventListener('change', (e) => {
        userSettings.smokeTrail = Boolean(e.target.checked);
        saveUserSettings();
        applyUserSettings();
    });

    document.getElementById('setDustToggle').addEventListener('change', (e) => {
        userSettings.dustTrail = Boolean(e.target.checked);
        saveUserSettings();
        applyUserSettings();
    });

    document.getElementById('setSmokeColors').addEventListener('click', (e) => {
        const chip = e.target.closest('.smoke-color-chip[data-color]');
        if (!chip) return;
        const colorKey = chip.dataset.color;
        if (!SMOKE_COLOR_PRESETS[colorKey]) return;
        const cur = Array.isArray(userSettings.smokeColors) ? [...userSettings.smokeColors] : ['cyan'];
        const idx = cur.indexOf(colorKey);
        if (idx >= 0) {
            if (cur.length <= 1) {
                showToast('Keep at least one smoke color selected.');
                return;
            }
            cur.splice(idx, 1);
        } else {
            cur.push(colorKey);
        }
        userSettings.smokeColors = cur;
        saveUserSettings();
        syncSettingsDrawerInputs();
    });

    document.getElementById('setShowcaseToggle').addEventListener('change', (e) => {
        userSettings.showcase3d = Boolean(e.target.checked);
        saveUserSettings();
        applyUserSettings();
    });

    document.getElementById('setCompactToggle').addEventListener('change', (e) => {
        userSettings.compact = Boolean(e.target.checked);
        saveUserSettings();
        applyUserSettings();
    });

    document.getElementById('setAutoRefresh').addEventListener('change', (e) => {
        userSettings.autoRefreshMin = parseInt(e.target.value) || 0;
        saveUserSettings();
        scheduleAutoRefresh();
    });

    document.getElementById('settingsResetBtn').addEventListener('click', () => {
        userSettings = { ...DEFAULT_SETTINGS };
        hasShownThresholdAlert = false;
        saveUserSettings();
        applyUserSettings();
        syncSettingsDrawerInputs();
        scheduleAutoRefresh();
        refreshActiveCharts();
        if (document.getElementById('aqiTableBody')) selectCity('ALL');
        if (lastDetailState) {
            updateHealthActionCards(lastDetailState.aqi, lastDetailState.culprit, lastDetailState.cAdvisory, lastDetailState.riskTier);
        }
        showToast('Preferences reset to defaults.');
    });
}

window.addEventListener('DOMContentLoaded', async () => {
    applyUserSettings();
    initFluidSmoke();
    initSmokeTrail();
    initDustCursor();
    initCity3DShowcase();
    initMobileNav();
    initSettingsDrawer();

    const isDashboardPage = Boolean(document.getElementById('aqiTableBody'));
    const isIndustryPage = Boolean(document.getElementById('alertsTableBody'));
    if (!isDashboardPage && !isIndustryPage) return;

    initScrollExperience();
    bindSharedAuthEvents();
    bindDashboardEvents();

    const today = todayDDMMYYYY();
    const aqiDateEl = document.getElementById('aqiDate');
    const auditDateEl = document.getElementById('auditDate');
    if (aqiDateEl && !aqiDateEl.value) aqiDateEl.value = today;
    if (auditDateEl && !auditDateEl.value) auditDateEl.value = today;

    await restoreOfficialSession();

    if (isDashboardPage) {
        currentCityFilter = userSettings.defaultCity || 'ALL';
        await loadReport();
        if (stationsCache.length > 0) {
            const firstId = stationsCache[0].id;
            await loadDetail(firstId);
            await loadStationHistory(firstId);
            loadApiPastHistory();
        }
    }
    if (isIndustryPage) {
        await loadAlerts();
    }
});