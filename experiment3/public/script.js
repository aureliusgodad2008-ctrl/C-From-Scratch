/*
 * script.js — Frontend Controller for Mumbai AQI & Industrial Emission Auditor
 *
 * Responsibilities:
 *   1. Renders WebGL2 fluid smoke hero animation (with 2D Canvas fallback & hidden-tab pause).
 *   2. Calls Server.java /api/* endpoints (backed by compiled C `aqi_system --json`) via fetch().
 *   3. Fetches live & 30-day atmospheric history from Open-Meteo (with dynamic geocoding).
 *   4. Renders interactive Chart.js graphs, health guidance cards, CSV exports, and Official CRUD.
 */

/* In-memory session token plus cross-page HttpOnly cookie sync flag */
let officialSessionToken = null;
let officialAuthenticated = false;
function isOfficialActive() { return Boolean(officialSessionToken || officialAuthenticated); }

const SETTINGS_STORAGE_KEY = 'aqi_user_settings_v1';
const DEFAULT_SETTINGS = {
    theme: 'midnight',
    bgStyle: 'auto',
    defaultCity: 'ALL',
    healthProfile: 'general',
    alertThreshold: 150,
    smoke: true,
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
        return { ...DEFAULT_SETTINGS, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
    } catch (_) {
        return { ...DEFAULT_SETTINGS };
    }
}

function saveUserSettings() {
    try { localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(userSettings)); } catch (_) {}
}

const smokeResumers = [];
const showcaseResumers = [];
function applyUserSettings() {
    const root = document.documentElement;
    if (!root) return;
    root.dataset.theme = userSettings.theme || 'midnight';
    root.dataset.bg = userSettings.bgStyle || 'auto';
    root.dataset.surface = isLightSurface() ? 'light' : 'dark';
    root.classList.toggle('smoke-off', !userSettings.smoke);
    root.classList.toggle('density-compact', Boolean(userSettings.compact));

    const showcaseEl = document.getElementById('cityShowcaseCard');
    if (showcaseEl) showcaseEl.classList.toggle('hidden', userSettings.showcase3d === false);

    if (userSettings.smoke) {
        smokeResumers.forEach(fn => { try { fn(); } catch (_) {} });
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

/* ---------------- SUBTLE SLATE-GREY WEBGL FLUID SMOKE (#475569 / #94A3B8 on #0B0F19) ---------------- */
function initFluidSmoke() {
    const canvas = document.getElementById('fluidSmokeCanvas');
    if (!canvas) return;

    function sizeCanvas() {
        canvas.width = Math.max(1, window.innerWidth);
        canvas.height = Math.max(1, window.innerHeight);
    }
    sizeCanvas();
    window.addEventListener('resize', sizeCanvas);

    let ok = false;
    try { ok = startWebGLFluid(canvas); } catch (e) { ok = false; }
    if (!ok) start2DSmokeFallback(canvas);
}

function startWebGLFluid(canvas) {
    const gl = canvas.getContext('webgl2', {
        alpha: false, depth: false, stencil: false, antialias: false, preserveDrawingBuffer: false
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

    /* Theme-aware fluid smoke using live background/core/wisp uniforms */
    const displayFS = `
        precision highp float;
        varying vec2 vUv;
        uniform sampler2D uTexture;
        uniform vec3 uBgColor;
        uniform vec3 uCoreColor;
        uniform vec3 uWispColor;
        uniform float uSmokeMix;
        void main () {
            vec3 raw = texture2D(uTexture, vUv).rgb;
            float mag = max(raw.r, max(raw.g, raw.b));
            float density = 1.0 - exp(-mag * 1.18);

            vec3 smokeTint = mix(uCoreColor, uWispColor, smoothstep(0.16, 0.85, density));
            vec3 finalCol  = mix(uBgColor, smokeTint, density * uSmokeMix);
            gl_FragColor = vec4(finalCol, 1.0);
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
        gl.bindAttribLocation(p, 0, 'aPosition');
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return null;
        const uniforms = {};
        const count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
        for (let i = 0; i < count; i++) {
            const name = gl.getActiveUniform(p, i).name;
            uniforms[name] = gl.getUniformLocation(p, name);
        }
        return { program: p, uniforms };
    }

    const progs = {
        splat: createProg(splatFS), advect: createProg(advectionFS),
        curl: createProg(curlFS), vorticity: createProg(vorticityFS),
        divergence: createProg(divergenceFS), clear: createProg(clearFS),
        pressure: createProg(pressureFS), gradSub: createProg(gradSubFS),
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
    const simW = Math.round(128 * aspect), simH = 128;
    const dyeW = Math.round(512 * aspect), dyeH = 512;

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

    function splat(x, y, dx, dy, intensity) {
        const ratio = canvas.width / Math.max(1, canvas.height);
        gl.useProgram(progs.splat.program);
        gl.uniform1i(progs.splat.uniforms.uTarget, velocity.read.attach(0));
        gl.uniform1f(progs.splat.uniforms.aspectRatio, ratio);
        gl.uniform2f(progs.splat.uniforms.point, x, y);
        gl.uniform3f(progs.splat.uniforms.color, dx, dy, 0.0);
        gl.uniform1f(progs.splat.uniforms.radius, 0.0045);
        blit(velocity.write); velocity.swap();

        gl.uniform1i(progs.splat.uniforms.uTarget, dye.read.attach(0));
        gl.uniform3f(progs.splat.uniforms.color, intensity, intensity, intensity);
        gl.uniform1f(progs.splat.uniforms.radius, 0.0075);
        blit(dye.write); dye.swap();
    }

    /* Seed gentle volumetric grey mist plumes on load */
    for (let i = 0; i < 6; i++) {
        const ang = (i / 6) * Math.PI * 2;
        splat(0.2 + Math.random() * 0.6, 0.2 + Math.random() * 0.6,
              Math.cos(ang) * 240, Math.sin(ang) * 240, 0.42);
    }

    const pointer = { x: 0.5, y: 0.5, dx: 0, dy: 0, moved: false, hasPos: false, lastMoveTime: performance.now() };
    window.addEventListener('pointermove', (e) => {
        const nx = e.clientX / Math.max(1, window.innerWidth);
        const ny = 1.0 - e.clientY / Math.max(1, window.innerHeight);
        if (!pointer.hasPos) { pointer.x = nx; pointer.y = ny; pointer.hasPos = true; return; }
        pointer.dx = (nx - pointer.x) * 4400;
        pointer.dy = (ny - pointer.y) * 4400;
        pointer.x = nx; pointer.y = ny;
        pointer.moved = true;
        pointer.lastMoveTime = performance.now();
    }, { passive: true });

    let lastTime = performance.now(), ambientTimer = 0, rafId = null;

    function frame(now) {
        if (document.hidden || !userSettings.smoke) {
            rafId = null;
            return;
        }
        const dt = Math.min((now - lastTime) / 1000, 0.0166);
        lastTime = now;

        if (pointer.moved) {
            pointer.moved = false;
            splat(pointer.x, pointer.y, pointer.dx, pointer.dy, 0.34);
        }

        ambientTimer += dt;
        if (ambientTimer > 2.4 && now - pointer.lastMoveTime > 1500) {
            ambientTimer = 0;
            const ang = Math.random() * Math.PI * 2;
            splat(0.15 + Math.random() * 0.7, 0.15 + Math.random() * 0.7,
                  Math.cos(ang) * 190, Math.sin(ang) * 190, 0.32);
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
        for (let i = 0; i < 16; i++) {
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
        gl.uniform1f(progs.advect.uniforms.dissipation, 0.55);
        blit(dye.write); dye.swap();

        const pal = getActiveBackdropColors();
        gl.useProgram(progs.display.program);
        gl.uniform1i(progs.display.uniforms.uTexture, dye.read.attach(0));
        gl.uniform3f(progs.display.uniforms.uBgColor, pal.bg[0], pal.bg[1], pal.bg[2]);
        gl.uniform3f(progs.display.uniforms.uCoreColor, pal.core[0], pal.core[1], pal.core[2]);
        gl.uniform3f(progs.display.uniforms.uWispColor, pal.wisp[0], pal.wisp[1], pal.wisp[2]);
        gl.uniform1f(progs.display.uniforms.uSmokeMix, pal.mix);
        blit(null);

        rafId = requestAnimationFrame(frame);
    }
    const resumeWebGL = () => {
        if (!document.hidden && userSettings.smoke && rafId === null) {
            lastTime = performance.now();
            rafId = requestAnimationFrame(frame);
        }
    };
    smokeResumers.push(resumeWebGL);
    document.addEventListener('visibilitychange', resumeWebGL);
    if (userSettings.smoke) {
        rafId = requestAnimationFrame(frame);
    }
    return true;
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
    return Object.keys(byDay).sort().map(day => {
        const d = byDay[day];
        const pm10 = Number(avgArr(d.pm10).toFixed(1));
        const pm25 = Number(avgArr(d.pm25).toFixed(1));
        const aqi = calcCPCBFromDaily(pm10, pm25, avgArr(d.no2), avgArr(d.o3), avgArr(d.co), avgArr(d.so2));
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
    for (const p of (data.pollutants || [])) {
        const hasVal = (p.value !== null && p.value !== undefined);
        const val = hasVal ? Number(p.value) : NaN;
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
            <td data-label="Pollutant"><strong>${escapeHtml(p.name)}</strong></td>
            <td data-label="Reading">${hasVal ? val.toFixed(2) : 'N/A'}</td>
            <td data-label="Safe Lim">${lim.toFixed(1)}</td>
            <td data-label="Load"><div class="bar-track"><div class="bar-fill ${barCls}" style="width:${barPct}%"></div></div></td>
            <td data-label="Diff (+/-)" class="${diffCls}">${escapeHtml(diffStr)}</td>
            <td data-label="Sub-Idx"><strong>${p.subIndex === null || p.subIndex === undefined ? 'N/A' : escapeHtml(p.subIndex)}</strong></td>
        `;
        document.getElementById('detailTableBody').appendChild(tr);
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
                        <span>Mouse Fluid Smoke Backdrop</span>
                        <input type="checkbox" id="setSmokeToggle">
                    </label>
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