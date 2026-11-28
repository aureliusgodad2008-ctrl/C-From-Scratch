let officialPassword = null;
let stationsCache = [];
let cityBarChart = null;
let historyLineChart = null;
let pollutantBarChart = null;
let currentHistoryDays = 7;
let currentHistoryMetric = 'aqi';
let lastHistoryDailyData = [];

const MUMBAI_COORDS_BY_NAME = {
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
    "vile parle": { lat: 19.0990, lon: 72.8440 }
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

    /* Tone-mapped slate-grey smoke (#475569 core -> #94A3B8 wisps on #0B0F19) */
    const displayFS = `
        precision highp float;
        varying vec2 vUv;
        uniform sampler2D uTexture;
        void main () {
            vec3 raw = texture2D(uTexture, vUv).rgb;
            float mag = max(raw.r, max(raw.g, raw.b));
            float density = 1.0 - exp(-mag * 1.25);

            vec3 bg   = vec3(0.043, 0.059, 0.098); /* #0B0F19 */
            vec3 core = vec3(0.278, 0.333, 0.412); /* #475569 */
            vec3 wisp = vec3(0.580, 0.639, 0.722); /* #94A3B8 */

            vec3 smokeTint = mix(core, wisp, smoothstep(0.16, 0.85, density));
            vec3 finalCol  = mix(bg, smokeTint, density * 0.58);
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

    let lastTime = performance.now(), ambientTimer = 0;

    function frame(now) {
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

        gl.useProgram(progs.display.program);
        gl.uniform1i(progs.display.uniforms.uTexture, dye.read.attach(0));
        blit(null);

        requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
    return true;
}

function start2DSmokeFallback(canvas) {
    const ctx = canvas.getContext('2d');
    const puffs = [];
    let lastX = null, lastY = null;

    window.addEventListener('pointermove', (e) => {
        const vx = lastX !== null ? (e.clientX - lastX) * 0.2 : 0;
        const vy = lastY !== null ? (e.clientY - lastY) * 0.2 : 0;
        lastX = e.clientX; lastY = e.clientY;
        puffs.push({ x: e.clientX, y: e.clientY, vx, vy, r: 52, alpha: 0.16 });
        if (puffs.length > 70) puffs.shift();
    }, { passive: true });

    function loop() {
        ctx.fillStyle = '#0B0F19';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        for (let i = puffs.length - 1; i >= 0; i--) {
            const p = puffs[i];
            p.x += p.vx; p.y += p.vy;
            p.vx *= 0.96; p.vy *= 0.96;
            p.r += 1.4; p.alpha *= 0.97;
            if (p.alpha < 0.005) { puffs.splice(i, 1); continue; }
            const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
            g.addColorStop(0, `rgba(148, 163, 184, ${p.alpha})`);
            g.addColorStop(0.55, `rgba(71, 85, 105, ${p.alpha * 0.6})`);
            g.addColorStop(1, 'rgba(11, 15, 25, 0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
            ctx.fill();
        }
        requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);
}

/* ---------------- HELPERS & CPCB FORMULA MIRROR FOR PAST API TRENDS ---------------- */
function getCoordsForStation(station) {
    const lower = (station.place || '').toLowerCase();
    for (const key of Object.keys(MUMBAI_COORDS_BY_NAME)) {
        if (lower.includes(key)) return MUMBAI_COORDS_BY_NAME[key];
    }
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
    return '#b91c1c';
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

function calcSubIdx(val, lows, highs) {
    if (val == null || isNaN(val) || val < 0) return -1;
    const aqiL = [0, 51, 101, 201, 301, 401];
    const aqiH = [50, 100, 200, 300, 400, 500];
    for (let i = 0; i < 6; i++) {
        if (val <= highs[i]) {
            const clamped = Math.max(val, lows[i]);
            return Math.round(((aqiH[i] - aqiL[i]) / (highs[i] - lows[i])) * (clamped - lows[i]) + aqiL[i]);
        }
    }
    return 500;
}

function calcCPCBFromDaily(pm10, pm25, no2, o3, coMg, so2) {
    const subs = [
        calcSubIdx(pm10, [0, 51, 101, 251, 351, 431], [50, 100, 250, 350, 430, 550]),
        calcSubIdx(pm25, [0, 31, 61, 91, 121, 251], [30, 60, 90, 120, 250, 380]),
        calcSubIdx(no2,  [0, 41, 81, 181, 281, 401], [40, 80, 180, 280, 400, 520]),
        calcSubIdx(o3,   [0, 51, 101, 169, 209, 749], [50, 100, 168, 208, 748, 900]),
        calcSubIdx(coMg, [0, 1.1, 2.1, 10.1, 17.1, 34.1], [1.0, 2.0, 10.0, 17.0, 34.0, 50.0]),
        calcSubIdx(so2,  [0, 41, 81, 381, 801, 1601], [40, 80, 380, 800, 1600, 2100])
    ];
    return Math.max(...subs);
}

/* Tailored Actionable Health Recommendations */
function updateHealthActionCards(aqi, culprit, cAdvisory) {
    const v = parseInt(aqi);
    let mask = '', exercise = '', home = '', sensitive = '';

    if (isNaN(v) || v < 0) {
        mask = exercise = home = sensitive = 'Insufficient data for this locality. Check nearby Mumbai stations.';
    } else if (v <= 50) {
        mask = 'No mask needed. Air is clean and well within CPCB safe limits.';
        exercise = 'Ideal for outdoor running, cycling, and open-air sports.';
        home = 'Open windows freely for fresh cross-ventilation throughout the day.';
        sensitive = 'Safe for children, seniors, and asthma patients without restrictions.';
    } else if (v <= 100) {
        mask = 'Generally not required; optional surgical/N95 mask in dense road traffic.';
        exercise = 'Safe for normal outdoor workouts. Prefer morning hours before rush traffic.';
        home = 'Good for natural ventilation; keep street-facing windows shut during peak rush hour.';
        sensitive = 'Unusually sensitive individuals with asthma should keep rescue inhalers handy.';
    } else if (v <= 200) {
        mask = 'Recommended N95/FFP2 mask during long commutes, two-wheeler rides, or dusty zones.';
        exercise = 'Shorten intense outdoor cardio. Switch long runs to indoor gyms or early mornings.';
        home = 'Close windows facing main roads; run an air purifier in bedrooms if available.';
        sensitive = 'Children, elderly, and people with lung or heart conditions should reduce outdoor exertion.';
    } else if (v <= 300) {
        mask = 'Wear a well-fitted N95 mask whenever stepping outside for more than 15 minutes.';
        exercise = 'Avoid outdoor jogging or heavy sports; shift all workouts indoors.';
        home = 'Keep doors and windows sealed; run a HEPA air purifier on medium/high speed.';
        sensitive = 'High risk for asthma, COPD, and heart patients — avoid unnecessary outdoor travel.';
    } else if (v <= 400) {
        mask = 'Mandatory N95/N99 mask outdoors. Cloth and surgical masks do not block fine particulates.';
        exercise = 'Cancel all outdoor physical exertion immediately.';
        home = 'Seal window gaps, avoid indoor smoke/incense, and run HEPA purifiers continuously.';
        sensitive = 'Strict indoor stay advised for children, seniors, and anyone with respiratory conditions.';
    } else {
        mask = 'Emergency level: N95/N99 mask strictly mandatory even for brief outdoor exposure.';
        exercise = 'Zero outdoor activity. Avoid strenuous indoor exercise without purified air.';
        home = 'Create a clean-air room with sealed windows and continuous HEPA filtration.';
        sensitive = 'Severe health hazard for all groups. Seek medical advice if experiencing shortness of breath.';
    }

    const culpritMap = {
        'PM10': 'PM10 (coarse road & construction dust) is driving this locality’s AQI. Avoid active construction corridors and wear a mask near unpaved roads.',
        'PM2.5': 'PM2.5 (fine combustion & vehicle exhaust particles) is the main culprit. These reach deep into lungs—prefer N95 filtration and avoid heavy traffic corridors.',
        'NO2': 'NO2 (traffic & industrial combustion gas) is elevated. Stay away from idling traffic junctions and peak evening rush hours.',
        'O3': 'Ground-level Ozone (O3) peaks in bright afternoon sunlight. Schedule outdoor errands for early morning or after sunset.',
        'CO': 'Carbon Monoxide (CO) is elevated—avoid poorly ventilated basements, tunnels, and bumper-to-bumper traffic.',
        'SO2': 'Sulphur Dioxide (SO2) from industrial fuel burning is elevated; asthma patients should stay indoors and keep windows shut.'
    };

    document.getElementById('advMask').textContent = mask;
    document.getElementById('advExercise').textContent = exercise;
    document.getElementById('advHome').textContent = home;
    document.getElementById('advSensitive').textContent = sensitive;
    document.getElementById('advCulpritTitle').textContent =
        culprit && culprit !== 'NONE' ? `Primary Culprit: ${culprit}` : 'C Backend Health Summary';
    document.getElementById('advCulpritText').textContent =
        (culpritMap[culprit] || '') + (cAdvisory ? `  [C Engine Advisory: ${cAdvisory}]` : '');
}

/* ---------------- SMOOTH SCROLLING & SCROLL-SPY ---------------- */
function scrollToSection(sectionId, evt = null) {
    if (evt) evt.preventDefault();
    const el = document.getElementById(sectionId);
    if (!el || el.classList.contains('hidden')) return;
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

    const revealObs = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) entry.target.classList.add('revealed');
        });
    }, { threshold: 0.08 });
    document.querySelectorAll('.reveal').forEach(el => revealObs.observe(el));

    const spyObs = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                const id = entry.target.id;
                document.querySelectorAll('.nav-link, .rail-dot').forEach(link => {
                    link.classList.toggle('active', link.dataset.target === id);
                });
            }
        });
    }, { rootMargin: '-28% 0px -56% 0px' });

    document.querySelectorAll('section[id]').forEach(sec => spyObs.observe(sec));
    document.querySelectorAll('.nav-link, .rail-dot').forEach(link => {
        link.addEventListener('click', (e) => scrollToSection(link.dataset.target, e));
    });
}

/* ---------------- API BRIDGE ---------------- */
async function apiPost(endpoint, params = {}) {
    const body = new URLSearchParams(params);
    const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
    });
    const text = await res.text();
    const consoleEl = document.getElementById('rawConsole');
    consoleEl.textContent = text;
    if (text.startsWith('ERROR:')) consoleEl.classList.remove('hidden');
    return text;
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
function renderCityBarChart() {
    if (typeof Chart === 'undefined') return;
    const canvas = document.getElementById('cityBarChart');
    if (!canvas) return;
    const labels = stationsCache.map(s => s.place);
    const values = stationsCache.map(s => isNaN(parseInt(s.aqi)) ? 0 : parseInt(s.aqi));
    const colors = values.map(v => aqiColorHex(v));

    if (cityBarChart) cityBarChart.destroy();
    cityBarChart = new Chart(canvas, {
        type: 'bar',
        data: {
            labels,
            datasets: [{
                label: 'Current CPCB AQI',
                data: values,
                backgroundColor: colors,
                borderRadius: 7,
                maxBarThickness: 38
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            onClick: (_, elements) => {
                if (elements.length > 0) {
                    const idx = elements[0].index;
                    inspectStation(stationsCache[idx].id);
                }
            },
            plugins: {
                legend: { display: false },
                tooltip: {
                    callbacks: {
                        afterLabel: () => 'Click bar to inspect locality'
                    }
                }
            },
            scales: {
                x: { ticks: { color: '#cbd5e1', font: { size: 11 } }, grid: { display: false } },
                y: {
                    beginAtZero: true,
                    ticks: { color: '#94a3b8' },
                    grid: { color: 'rgba(148,163,184,0.12)' }
                }
            }
        }
    });
}

function renderPollutantBarChart(rows) {
    if (typeof Chart === 'undefined') return;
    const canvas = document.getElementById('pollutantBarChart');
    if (!canvas) return;
    const labels = rows.map(r => r.name);
    const pcts = rows.map(r => r.pct);
    const colors = rows.map(r => r.over ? '#ef4444' : (r.pct > 75 ? '#eab308' : '#22c55e'));

    if (pollutantBarChart) pollutantBarChart.destroy();
    pollutantBarChart = new Chart(canvas, {
        type: 'bar',
        data: {
            labels,
            datasets: [{
                label: '% of CPCB Safe Limit',
                data: pcts,
                backgroundColor: colors,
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
                    ticks: { color: '#94a3b8', callback: v => v + '%' },
                    grid: { color: 'rgba(148,163,184,0.12)' }
                },
                y: { ticks: { color: '#e2e8f0', font: { weight: '600' } }, grid: { display: false } }
            }
        }
    });
}

function renderHistoryLineChart() {
    if (typeof Chart === 'undefined' || lastHistoryDailyData.length === 0) return;
    const canvas = document.getElementById('historyLineChart');
    if (!canvas) return;

    const labels = lastHistoryDailyData.map(d => d.label);
    const keyMap = {
        aqi: { field: 'aqi', label: 'Daily Avg Indian AQI (CPCB)', color: '#38bdf8' },
        pm25: { field: 'pm25', label: 'Daily Avg PM2.5 (µg/m³)', color: '#c084fc' },
        pm10: { field: 'pm10', label: 'Daily Avg PM10 (µg/m³)', color: '#fb923c' }
    };
    const cfg = keyMap[currentHistoryMetric] || keyMap.aqi;
    const values = lastHistoryDailyData.map(d => d[cfg.field]);

    if (historyLineChart) historyLineChart.destroy();
    historyLineChart = new Chart(canvas, {
        type: 'line',
        data: {
            labels,
            datasets: [{
                label: cfg.label,
                data: values,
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
                legend: { labels: { color: '#e2e8f0' } }
            },
            scales: {
                x: { ticks: { color: '#94a3b8', maxTicksLimit: 10 }, grid: { color: 'rgba(148,163,184,0.08)' } },
                y: { beginAtZero: true, ticks: { color: '#94a3b8' }, grid: { color: 'rgba(148,163,184,0.12)' } }
            }
        }
    });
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
    const lats = stations.map(s => getCoordsForStation(s).lat);
    const lons = stations.map(s => getCoordsForStation(s).lon);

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

async function loadApiPastHistory(showOverlay = false) {
    const id = document.getElementById('historyStationSelect').value;
    const station = stationsCache.find(s => s.id === id);
    if (!station) return;

    const coords = getCoordsForStation(station);
    const summaryEl = document.getElementById('historyApiSummary');
    summaryEl.textContent = `Fetching past ${currentHistoryDays} days of atmospheric history for ${station.place}...`;

    if (showOverlay) {
        showApiLoader(
            `Loading ${currentHistoryDays}-Day History`,
            `Pulling past hourly readings for ${station.place} from Open-Meteo...`,
            45
        );
    }

    try {
        const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${coords.lat}&longitude=${coords.lon}&hourly=pm10,pm2_5,nitrogen_dioxide,ozone,carbon_monoxide,sulphur_dioxide&past_days=${currentHistoryDays}&forecast_days=1&timezone=Asia%2FKolkata`;
        const res = await fetch(url);
        if (!res.ok) throw new Error('Historical API request failed');
        if (showOverlay) showApiLoader(`Processing CPCB Sub-Indices...`, `Aggregating daily trends for ${station.place}`, 85);

        const json = await res.json();
        const h = json.hourly || {};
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
        lastHistoryDailyData = Object.keys(byDay).sort().map(day => {
            const d = byDay[day];
            const pm10 = Number(avgArr(d.pm10).toFixed(1));
            const pm25 = Number(avgArr(d.pm25).toFixed(1));
            const aqi = calcCPCBFromDaily(pm10, pm25, avgArr(d.no2), avgArr(d.o3), avgArr(d.co), avgArr(d.so2));
            const parts = day.split('-');
            return { day, label: `${parts[2]}/${parts[1]}`, pm10, pm25, aqi };
        });

        const aqis = lastHistoryDailyData.map(d => d.aqi).filter(v => v >= 0);
        const minAqi = Math.min(...aqis);
        const maxAqi = Math.max(...aqis);
        const avgAqi = (aqis.reduce((a, b) => a + b, 0) / aqis.length).toFixed(1);

        summaryEl.textContent = `${station.place} (${currentHistoryDays}-Day Open-Meteo History): Avg AQI ${avgAqi}  |  Best Day: ${minAqi}  |  Peak Day: ${maxAqi}`;
        renderHistoryLineChart();
    } catch (err) {
        summaryEl.textContent = `Could not reach Open-Meteo archive (check internet). Showing C backend saved history below.`;
    } finally {
        if (showOverlay) hideApiLoader();
    }
}

async function loadStationHistory(targetId = null) {
    const id = targetId || document.getElementById('historyStationSelect').value;
    if (!id) return;

    const text = await apiPost('/api/history', { id });
    const tbody = document.getElementById('cHistoryTableBody');
    const summaryEl = document.getElementById('cHistorySummary');
    tbody.innerHTML = '';

    if (text.trim() === '404 Not Found') {
        summaryEl.textContent = 'Run "javac Server.java" and restart "java Server" so /api/history is active.';
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:#f87171;">Server.java needs to be recompiled &amp; restarted to load C history.</td></tr>';
        return;
    }

    const lines = text.split('\n');
    for (const raw of lines) {
        const line = raw.trim();
        const m = line.match(/^(\S+)\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)\s+(\d+|N\/A)\s+(Good|Satisfactory|Moderate|Poor|Very Poor|Severe|Insufficient)\s+(\S+)$/);
        if (m) {
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td><strong>${m[1]}</strong></td>
                <td>${m[2]}</td>
                <td>${m[3]}</td>
                <td><strong>${m[4]}</strong></td>
                <td><span class="badge ${categoryClass(m[5])}">${m[5]}</span></td>
                <td>${m[6]}</td>
            `;
            tbody.appendChild(tr);
        }
        if (line.startsWith('History Summary:')) {
            summaryEl.textContent = line;
        }
    }

    if (tbody.children.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:#94a3b8;">No historical entries stored yet in AQI_DATA.DAT for this station.</td></tr>';
    }
}

async function syncAllMumbaiLive() {
    if (!officialPassword || stationsCache.length === 0) return;
    const btn = document.getElementById('syncLiveAllBtn');
    btn.disabled = true;
    btn.textContent = 'Syncing Live API...';
    showApiLoader('Syncing Live Mumbai AQI', 'Fetching real-time satellite & sensor data from Open-Meteo...', 15);

    try {
        const liveMap = await fetchLivePollutants(stationsCache);
        const dateStr = todayDDMMYYYY();

        for (let idx = 0; idx < stationsCache.length; idx++) {
            const s = stationsCache[idx];
            const vals = liveMap[s.id];
            if (!vals) continue;
            const pct = Math.round(25 + ((idx + 1) / stationsCache.length) * 65);
            showApiLoader(
                `Updating C Backend (${idx + 1}/${stationsCache.length})`,
                `Computing CPCB AQI & writing ${s.place} to AQI_DATA.DAT...`,
                pct
            );
            const endpoint = (s.aqi === 'N/A') ? '/api/add-aqi' : '/api/edit-aqi';
            const payload = { pass: officialPassword, id: s.id, date: dateStr, hours: 24 };
            for (let i = 0; i < 8; i++) payload['p' + i] = vals[i];
            await apiPost(endpoint, payload);
        }

        showApiLoader('Refreshing Dashboard...', 'Reloading updated C reports & charts', 96);
        await loadReport();
        await loadDetail();
        await loadStationHistory();
        showToast(`Synced live Open-Meteo readings for ${stationsCache.length} Mumbai stations via C backend!`);
    } catch (err) {
        showToast('Could not reach Open-Meteo API. Check internet connection.', true);
    } finally {
        hideApiLoader();
        btn.disabled = false;
        btn.textContent = 'Sync Live Mumbai AQI (Open-Meteo)';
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
            .map(r => `${r.station} (${r.pollutant_id}: avg ${r.pollutant_avg})`).join(' • ');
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
function renderAQITable() {
    const query = (document.getElementById('stationSearch').value || '').toLowerCase();
    const catFilter = document.getElementById('categoryFilter').value;
    const tbody = document.getElementById('aqiTableBody');
    tbody.innerHTML = '';

    const filtered = stationsCache.filter(s => {
        const matchesText = s.place.toLowerCase().includes(query) || s.id.includes(query);
        const matchesCat = (catFilter === 'ALL') || (s.status.toLowerCase() === catFilter.toLowerCase());
        return matchesText && matchesCat;
    });

    if (filtered.length === 0) {
        tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:#94a3b8;">No matching stations found.</td></tr>';
        return;
    }

    filtered.forEach(s => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td>${s.id}</td>
            <td><strong>${s.place}</strong></td>
            <td>${s.city}</td>
            <td class="${parseFloat(s.pm10) > 100 ? 'diff-over' : ''}">${s.pm10}</td>
            <td class="${parseFloat(s.pm25) > 60 ? 'diff-over' : ''}">${s.pm25}</td>
            <td><strong>${s.aqi}</strong></td>
            <td><span class="badge ${categoryClass(s.status)}">${s.status}</span></td>
            <td>
                <button class="btn btn-glass btn-small" onclick="inspectStation('${s.id}')">Inspect</button>
                <button class="btn btn-glass btn-small" onclick="viewHistoryFor('${s.id}')">Trends</button>
            </td>
        `;
        tbody.appendChild(tr);
    });
}

async function loadReport() {
    const text = await apiPost('/api/report');
    const lines = text.split('\n');
    stationsCache = [];

    let inTable = false;
    for (const raw of lines) {
        const line = raw.trim();
        if (line.startsWith('---') && line.includes('-----')) {
            if (inTable) { inTable = false; continue; }
            inTable = true;
            continue;
        }
        if (inTable && /^\d+\s+/.test(line)) {
            const m = line.match(/^(\d+)\s+(.+?)\s+(-?\d+\.\d+|N\/A)\s+(-?\d+\.\d+|N\/A)\s+(\d+|N\/A)\s+(.+)$/);
            if (m) {
                const placeCity = m[2].trim();
                const parts = placeCity.split(/\s{2,}/);
                stationsCache.push({
                    id: m[1],
                    place: parts.length > 1 ? parts.slice(0, -1).join(' ') : placeCity,
                    city: parts.length > 1 ? parts[parts.length - 1] : 'Mumbai',
                    pm10: m[3], pm25: m[4], aqi: m[5], status: m[6].trim()
                });
            }
        }

        const avgMatch = line.match(/City Average AQI \((\d+) places\):\s*([\d.]+)\s*\(([^)]+)\)/);
        if (avgMatch) {
            const avg = parseFloat(avgMatch[2]), cat = avgMatch[3], count = avgMatch[1];
            document.getElementById('kpiCityAqi').textContent = avg.toFixed(2);
            document.getElementById('kpiCityCat').innerHTML =
                `<span class="badge ${categoryClass(cat)}">${cat}</span> (${count} valid places)`;
            document.getElementById('heroAqiVal').textContent = Math.round(avg);
            const hb = document.getElementById('heroAqiBadge');
            hb.textContent = `${cat} (${avg.toFixed(1)})`;
            hb.className = `badge ${categoryClass(cat)}`;

            const ring = document.getElementById('heroRingProgress');
            const circumference = 414.7;
            const ratio = Math.min(1, Math.max(0.05, avg / 500));
            ring.style.strokeDashoffset = (circumference * (1 - ratio)).toFixed(1);
            ring.style.stroke = aqiColorHex(avg);
        }

        const extMatch = line.match(/Cleanest Area:\s*(.+?)\s*\|\s*Worst Hotspot:\s*(.+?)\s*\|\s*Above Safe \(>100\):\s*(\d+)/);
        if (extMatch) {
            document.getElementById('heroCleanest').textContent = extMatch[1];
            document.getElementById('heroWorst').textContent = extMatch[2];
            document.getElementById('kpiAboveSafe').textContent = `${extMatch[3]} station(s) currently above safe AQI (>100)`;
        }

        if (line.startsWith('City Advisory:')) {
            document.getElementById('heroHealthAdvice').textContent = line.replace('City Advisory:', '').trim();
        }
    }

    document.getElementById('kpiStationCount').textContent = stationsCache.length;
    renderAQITable();
    renderCityBarChart();
    populateStationDropdowns();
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
    loadDetail();
    scrollToSection('detailTab');
}

function viewHistoryFor(id) {
    document.getElementById('historyStationSelect').value = id;
    loadApiPastHistory();
    loadStationHistory(id);
    scrollToSection('historyTab');
}

async function loadDetail(targetId = null, fillEditForm = false) {
    const id = targetId || document.getElementById('detailStationSelect').value;
    if (!id) return;

    const text = await apiPost('/api/detail', { id });
    const lines = text.split('\n');

    if (!fillEditForm) {
        document.getElementById('detailTableBody').innerHTML = '';
        document.getElementById('detailFooter').textContent = '';
    }

    let pIdx = 0, foundReading = false;
    let finalAqi = -1, finalCat = 'Insufficient', culprit = 'NONE', cAdvisory = '';
    const chartRows = [];

    for (const raw of lines) {
        const line = raw.trim();

        const meta = line.match(/Place:\s*(.+?),\s*(.+?)\s*\|\s*Date:\s*(\S+)\s*\|\s*Hours:\s*(\d+)/);
        if (meta) {
            foundReading = true;
            if (fillEditForm) {
                document.getElementById('aqiModeSelect').value = 'edit-aqi';
                document.getElementById('aqiDate').value = meta[3];
                document.getElementById('aqiHours').value = meta[4];
            } else {
                document.getElementById('detailMeta').textContent =
                    `Locality: ${meta[1]}, ${meta[2]}  |  Last Reading: ${meta[3]}  |  Valid Sensor Hours: ${meta[4]}/24`;
            }
        }

        const row = line.match(/^(PM10|PM2\.5|NO2|O3|CO|SO2|NH3|Pb)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)$/);
        if (row) {
            if (fillEditForm) {
                const input = document.getElementById('p' + pIdx);
                if (input) input.value = (row[2] === 'N/A') ? -1 : parseFloat(row[2]);
                pIdx++;
            } else {
                const val = parseFloat(row[2]);
                const lim = parseFloat(row[4]);
                const rawPct = (!isNaN(val) && lim > 0) ? Math.round((val / lim) * 100) : 0;
                const barPct = Math.min(100, rawPct);
                const over = (!isNaN(val) && val > lim);
                const barCls = over ? 'bar-over' : (rawPct > 75 ? 'bar-warn' : 'bar-safe');
                const diffStr = row[5];
                const diffCls = diffStr.startsWith('+') ? 'diff-over' : (diffStr.startsWith('-') ? 'diff-safe' : '');

                chartRows.push({ name: row[1], pct: rawPct, over });

                const tr = document.createElement('tr');
                tr.innerHTML = `
                    <td><strong>${row[1]}</strong></td>
                    <td>${row[2]}</td>
                    <td>${row[4]}</td>
                    <td><div class="bar-track"><div class="bar-fill ${barCls}" style="width:${barPct}%"></div></div></td>
                    <td class="${diffCls}">${diffStr}</td>
                    <td><strong>${row[6]}</strong></td>
                `;
                document.getElementById('detailTableBody').appendChild(tr);
            }
        }

        const finMatch = line.match(/^Final AQI:\s*(\d+)\s*\(([^)]+)\)\s*\|\s*Culprit Pollutant:\s*(\S+)/);
        if (!fillEditForm && finMatch) {
            finalAqi = parseInt(finMatch[1]);
            finalCat = finMatch[2];
            culprit = finMatch[3];
            document.getElementById('detailFooter').textContent = line;
        }
        if (!fillEditForm && line.startsWith('Health Advisory:')) {
            cAdvisory = line.replace('Health Advisory:', '').trim();
        }
    }

    if (!fillEditForm) {
        const hb = document.getElementById('detailHeaderBadge');
        hb.textContent = finalAqi >= 0 ? `AQI ${finalAqi} • ${finalCat}` : 'Insufficient Data';
        hb.className = `badge ${categoryClass(finalCat)}`;
        updateHealthActionCards(finalAqi, culprit, cAdvisory);
        if (chartRows.length > 0) renderPollutantBarChart(chartRows);
    } else if (!foundReading) {
        document.getElementById('aqiModeSelect').value = 'add-aqi';
        document.getElementById('aqiDate').value = todayDDMMYYYY();
        document.getElementById('aqiHours').value = 24;
        for (let i = 0; i < 8; i++) document.getElementById('p' + i).value = -1;
    }
}

async function loadAlerts() {
    const text = await apiPost('/api/alerts');
    const lines = text.split('\n');
    const tbody = document.getElementById('alertsTableBody');
    tbody.innerHTML = '';

    let violations = 0, totalPenalty = 0;

    for (const raw of lines) {
        const line = raw.trim();
        const m = line.match(/^(\d+)\s+(.+?)\s+(\S+)\s+(VIOLATION|CLEAR)\s+(\+?[\d.]+)\s+([\d.]+)$/);
        if (m) {
            const isViol = m[4] === 'VIOLATION';
            if (isViol) { violations++; totalPenalty += parseFloat(m[6]); }
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td>${m[1]}</td>
                <td><strong>${m[2].trim()}</strong></td>
                <td>${m[3]}</td>
                <td><span class="badge ${isViol ? 'cat-verypoor' : 'cat-good'}">${m[4]}</span></td>
                <td class="${isViol ? 'diff-over' : 'diff-safe'}">${m[5]}</td>
                <td><strong>₹${m[6]}</strong></td>
            `;
            tbody.appendChild(tr);
        }
    }

    document.getElementById('kpiViolations').textContent = violations;
    document.getElementById('kpiTotalPenalty').textContent = `Total Simulated Penalty: ₹${totalPenalty.toFixed(2)}`;
}

async function loadIndustries() {
    if (!officialPassword) return;
    const text = await apiPost('/api/industries', { pass: officialPassword });
    const sel = document.getElementById('auditIndSelect');
    sel.innerHTML = '';
    const matches = [...text.matchAll(/\[(\d+):([^\]]+)\]/g)];
    matches.forEach(m => {
        const opt = document.createElement('option');
        opt.value = m[1];
        opt.textContent = `[${m[1]}] ${m[2]}`;
        sel.appendChild(opt);
    });
}

function setOfficialMode(enabled) {
    document.querySelectorAll('.official-only').forEach(el => {
        el.classList.toggle('hidden', !enabled);
        if (enabled && el.classList.contains('reveal')) el.classList.add('revealed');
    });
    document.getElementById('loginOpenBtn').classList.toggle('hidden', enabled);
    document.getElementById('logoutBtn').classList.toggle('hidden', !enabled);

    const badge = document.getElementById('roleBadge');
    badge.textContent = enabled ? 'Official' : 'Public';
    badge.className = 'badge ' + (enabled ? 'badge-official' : 'badge-public');
    if (!enabled) scrollToSection('homeTab');
}

/* ---------------- EVENT WIRING ---------------- */
document.getElementById('stationSearch').addEventListener('input', renderAQITable);
document.getElementById('categoryFilter').addEventListener('change', renderAQITable);
document.getElementById('aqiStationSelect').addEventListener('change', e => loadDetail(e.target.value, true));
document.getElementById('detailStationSelect').addEventListener('change', () => loadDetail());
document.getElementById('historyStationSelect').addEventListener('change', (e) => {
    loadApiPastHistory();
    loadStationHistory(e.target.value);
});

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

document.getElementById('loginOpenBtn').onclick = () => {
    document.getElementById('loginModal').classList.remove('hidden');
    document.getElementById('loginPassword').focus();
};
document.getElementById('loginCancelBtn').onclick = () => document.getElementById('loginModal').classList.add('hidden');
document.getElementById('logoutBtn').onclick = () => {
    officialPassword = null;
    setOfficialMode(false);
    showToast('Logged out to Public Citizen Mode.');
};

document.getElementById('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const pass = document.getElementById('loginPassword').value.trim();
    const res = await apiPost('/api/login', { pass });
    document.getElementById('loginModal').classList.add('hidden');
    document.getElementById('loginPassword').value = '';

    if (res.startsWith('LOGIN_OK')) {
        officialPassword = pass;
        setOfficialMode(true);
        await loadIndustries();
        if (stationsCache.length > 0) loadDetail(document.getElementById('aqiStationSelect').value, true);
        showToast('Official Login verified by C backend! Official controls unlocked.');
    } else {
        showToast('Wrong password! Staying in Public Mode.', true);
    }
});

document.getElementById('aqiForm').addEventListener('submit', async e => {
    e.preventDefault();
    const mode = document.getElementById('aqiModeSelect').value;
    const payload = {
        pass: officialPassword,
        id: document.getElementById('aqiStationSelect').value,
        date: document.getElementById('aqiDate').value,
        hours: document.getElementById('aqiHours').value
    };
    for (let i = 0; i < 8; i++) payload['p' + i] = document.getElementById('p' + i).value;
    const out = await apiPost('/api/' + mode, payload);
    if (out.includes('Error')) {
        showToast('Could not update AQI. Open the C Console below.', true);
    } else {
        showToast('AQI saved & recalculated inside AQI_DATA.DAT via C!');
        await loadReport();
        await loadDetail();
        await loadStationHistory();
    }
});

document.getElementById('stationForm').addEventListener('submit', async e => {
    e.preventDefault();
    const out = await apiPost('/api/add-station', {
        pass: officialPassword,
        id: document.getElementById('stId').value,
        name: document.getElementById('stName').value,
        city: document.getElementById('stCity').value
    });
    if (out.includes('Error:')) showToast(out.trim(), true);
    else {
        showToast('New Mumbai station saved in STATIONS.DAT!');
        e.target.reset();
        document.getElementById('stCity').value = 'Mumbai';
        await loadReport();
    }
});

document.getElementById('industryForm').addEventListener('submit', async e => {
    e.preventDefault();
    const payload = {
        pass: officialPassword,
        id: document.getElementById('indId').value,
        name: document.getElementById('indName').value,
        zone: document.getElementById('indZone').value,
        rate: document.getElementById('indRate').value
    };
    for (let i = 0; i < 5; i++) payload['l' + i] = document.getElementById('l' + i).value;
    const out = await apiPost('/api/add-industry', payload);
    if (out.includes('Error:')) showToast(out.trim(), true);
    else {
        showToast('Industrial unit saved to INDUSTRY.DAT!');
        await loadIndustries();
    }
});

document.getElementById('auditForm').addEventListener('submit', async e => {
    e.preventDefault();
    const payload = {
        pass: officialPassword,
        id: document.getElementById('auditIndSelect').value,
        date: document.getElementById('auditDate').value
    };
    for (let i = 0; i < 5; i++) payload['m' + i] = document.getElementById('m' + i).value;
    const out = await apiPost('/api/audit', payload);
    if (out.includes('VIOLATION DETECTED')) showToast('Audit logged: EMISSION VIOLATION DETECTED!', true);
    else showToast('Audit logged: CLEAR (Within limits).');
    await loadAlerts();
});

window.addEventListener('DOMContentLoaded', async () => {
    initFluidSmoke();
    initScrollExperience();
    await loadReport();
    await loadAlerts();
    if (stationsCache.length > 0) {
        const firstId = stationsCache[0].id;
        await loadDetail(firstId);
        await loadStationHistory(firstId);
        loadApiPastHistory();
    }
});