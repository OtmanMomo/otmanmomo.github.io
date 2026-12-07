import { FilesetResolver, PoseLandmarker } from "./8-vision_bundle.mjs";

const $ = (id) => document.getElementById(id);
const video = $("v"), ov = $("ov"), ctx = ov.getContext("2d");
const dbg = (window.__dbg = { detected: false, score: 0, hint: "", matched: false, delegate: "", ms: 0, shots: 0 });

/* ---------- Pose library (angles in degrees, screen space: 0 = down, 90 = toward screen-right, 180 = up) ---------- */
const POSES = [
  { n: "وقفة عادية", t: 0, la: [-12, -8], ra: [12, 8], ll: [-5, -3], rl: [5, 3] },
  { n: "يد على الخصر", up: 1, t: 0, la: [-38, 35], ra: [12, 8], ll: [-5, -3], rl: [5, 3] },
  { n: "يدان على الخصر", t: 0, la: [-38, 35], ra: [38, -35], ll: [-12, -6], rl: [12, 6] },
  { n: "يد مرفوعة", up: 1, t: 0, la: [-12, -8], ra: [150, 172], ll: [-5, -3], rl: [5, 3] },
  { n: "يدان مرفوعتان", up: 1, t: 0, la: [-150, -168], ra: [150, 168], ll: [-5, -3], rl: [5, 3] },
  { n: "حرف T", up: 1, t: 0, la: [-90, -90], ra: [90, 90], ll: [-5, -3], rl: [5, 3] },
  { n: "ذراعان مطويتان", up: 1, t: 0, la: [-15, 82], ra: [15, -82], ll: [-5, -3], rl: [5, 3] },
  { n: "يدان خلف الرأس", up: 1, t: 0, la: [-125, 140], ra: [125, -140], ll: [-5, -3], rl: [5, 3] },
  { n: "مشية", t: 0, la: [-22, -8], ra: [25, 15], ll: [-14, -4], rl: [18, 4] },
  { n: "وقفة واسعة", t: 0, la: [-30, -20], ra: [30, 20], ll: [-20, -12], rl: [20, 12] },
];
const SEGS = [ // [side, joint chain index in pose array, name]
  ["la", 0, "أعلى الذراع"], ["la", 1, "الساعد"], ["ra", 0, "أعلى الذراع"], ["ra", 1, "الساعد"],
  ["ll", 0, "الفخذ"], ["ll", 1, "الساق"], ["rl", 0, "الفخذ"], ["rl", 1, "الساق"],
];
const dir = (d) => [Math.sin((d * Math.PI) / 180), Math.cos((d * Math.PI) / 180)];
const add = (p, v, k) => [p[0] + v[0] * k, p[1] + v[1] * k];

// Build skeleton points from a pose, anchor = shoulder midpoint, u = torso unit in px
function build(pose, a, u) {
  const t = dir(pose.t);
  const hipM = add(a, t, u);
  const sL = [a[0] - 0.45 * u, a[1]], sR = [a[0] + 0.45 * u, a[1]];
  const hL = [hipM[0] - 0.26 * u, hipM[1]], hR = [hipM[0] + 0.26 * u, hipM[1]];
  const chain = (s, ang, l1, l2) => { const e = add(s, dir(ang[0]), l1 * u); return [s, e, add(e, dir(ang[1]), l2 * u)]; };
  return {
    la: chain(sL, pose.la, 0.75, 0.7), ra: chain(sR, pose.ra, 0.75, 0.7),
    ll: chain(hL, pose.ll, 1.05, 1.0), rl: chain(hR, pose.rl, 1.05, 1.0),
    head: [a[0], a[1] - 0.55 * u], hr: 0.27 * u, sL, sR, hL, hR,
  };
}

function drawSkel(c, sk, pose, u, colors, alpha) {
  c.save(); c.globalAlpha = alpha; c.lineCap = "round"; c.lineJoin = "round";
  const limb = (pts, col) => {
    for (const [w, st] of [[0.2 * u + 5, "#fff"], [0.2 * u, col]]) {
      c.lineWidth = w; c.strokeStyle = st; c.beginPath(); c.moveTo(...pts[0]); c.lineTo(...pts[1]); c.lineTo(...pts[2]); c.stroke();
    }
  };
  const def = "#ffb347";
  for (const [w, st] of [[0.2 * u + 5, "#fff"], [0.2 * u, def]]) { // torso
    c.lineWidth = w; c.strokeStyle = st; c.beginPath();
    c.moveTo(...sk.sL); c.lineTo(...sk.sR); c.lineTo(...sk.hR); c.lineTo(...sk.hL); c.closePath(); c.stroke();
  }
  limb(sk.la, colors?.la || def); limb(sk.ra, colors?.ra || def);
  if (!pose.up) { limb(sk.ll, colors?.ll || def); limb(sk.rl, colors?.rl || def); }
  c.lineWidth = 5; c.strokeStyle = "#fff"; c.fillStyle = def + "99";
  c.beginPath(); c.arc(sk.head[0], sk.head[1], sk.hr, 0, 7); c.fill(); c.stroke();
  c.restore();
}

/* ---------- Pose strip ---------- */
let cur = 0;
const strip = $("strip");
POSES.forEach((p, i) => {
  const d = document.createElement("div"); d.className = "pc" + (i === 0 ? " on" : "");
  const cv = document.createElement("canvas"); cv.width = 128; cv.height = 168;
  const k = cv.getContext("2d"), u = 24;
  drawSkel(k, build(p, [64, 44], u), p, u, null, 1);
  d.append(cv, p.n); d.onclick = () => { cur = i; [...strip.children].forEach((e, j) => e.classList.toggle("on", j === i)); resetMatch(); };
  strip.append(d);
});

/* ---------- Camera ---------- */
let facing = "user", stream = null;
async function startCam() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: facing }, width: { ideal: 960 }, height: { ideal: 720 } } });
  video.srcObject = stream; await video.play().catch(() => {});
  const s = stream.getVideoTracks()[0].getSettings();
  if (s.facingMode) facing = s.facingMode === "environment" ? "environment" : "user";
  video.classList.toggle("mirror", facing === "user");
}
$("flip").onclick = async () => { facing = facing === "user" ? "environment" : "user"; smooth = null; resetMatch(); try { await startCam(); } catch (e) { say("تعذر تبديل الكاميرا"); } };

/* ---------- Model ---------- */
let landmarker = null;
async function loadModel() {
  const fs = { wasmLoaderPath: "./9-vision_wasm_internal.js", wasmBinaryPath: "./11-vision_wasm_internal.wasm" };
  const mk = (delegate) => PoseLandmarker.createFromOptions(fs, {
    baseOptions: { modelAssetPath: "./10-pose_landmarker_lite.task", delegate }, runningMode: "VIDEO", numPoses: 1,
    minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  });
  try { landmarker = await mk("GPU"); dbg.delegate = "GPU"; } catch (e) { landmarker = await mk("CPU"); dbg.delegate = "CPU"; }
}

/* ---------- Geometry: video-normalized -> display px ---------- */
function mapPt(l, cw, ch) {
  const vw = video.videoWidth, vh = video.videoHeight, sc = Math.max(cw / vw, ch / vh);
  const ox = (cw - vw * sc) / 2, oy = (ch - vh * sc) / 2;
  const nx = facing === "user" ? 1 - l.x : l.x;
  return [nx * vw * sc + ox, l.y * vh * sc + oy, l.visibility ?? 1];
}
function resize() {
  const d = Math.min(window.devicePixelRatio || 1, 2);
  ov.width = innerWidth * d; ov.height = innerHeight * d;
}
addEventListener("resize", resize); resize();

/* ---------- Detection loop + matching ---------- */
let P = null, smooth = null, lastT = -1, lastRun = 0, interval = 0, msAvg = 0;
let matchSince = 0, counting = 0, cooldown = 0, autoOn = true, hideGuide = false, lastColors = null;

function say(t) { dbg.hint = t; $("hinttxt").textContent = t; }
function resetMatch() { matchSince = 0; cancelCount(); }
function cancelCount() { counting = 0; $("count").style.display = "none"; }

function detect(now) {
  if (!landmarker || video.readyState < 2 || video.currentTime === lastT || now - lastRun < interval) return;
  lastT = video.currentTime; lastRun = now;
  const t0 = performance.now();
  let res; try { res = landmarker.detectForVideo(video, t0); } catch (e) { return; }
  const dt = performance.now() - t0; msAvg = msAvg ? msAvg * 0.9 + dt * 0.1 : dt; dbg.ms = Math.round(msAvg);
  interval = msAvg > 45 ? Math.min(90, msAvg * 0.8) : 0;
  const lm = res.landmarks && res.landmarks[0];
  if (!lm) { P = null; smooth = null; return; }
  const cw = ov.width, ch = ov.height;
  const raw = lm.map((l) => mapPt(l, cw, ch));
  if (!smooth) smooth = raw; else smooth = raw.map((p, i) => [smooth[i][0] * 0.5 + p[0] * 0.5, smooth[i][1] * 0.5 + p[1] * 0.5, p[2]]);
  P = smooth;
}

const ang = (a, b) => (Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI;
const wrap = (d) => Math.abs(((d + 540) % 360) - 180);

function evaluate() {
  const pose = POSES[cur], cw = ov.width, ch = ov.height;
  if (!P) return { a: [cw / 2, ch * 0.3], u: ch * 0.16, found: false };
  const left = P[11][0] < P[12][0];
  const I = left ? { sh: 11, el: 13, wr: 15, hp: 23, kn: 25, an: 27 } : { sh: 12, el: 14, wr: 16, hp: 24, kn: 26, an: 28 };
  const J = left ? { sh: 12, el: 14, wr: 16, hp: 24, kn: 26, an: 28 } : { sh: 11, el: 13, wr: 15, hp: 23, kn: 25, an: 27 };
  const sw = Math.hypot(P[11][0] - P[12][0], P[11][1] - P[12][1]);
  const a = [(P[11][0] + P[12][0]) / 2, (P[11][1] + P[12][1]) / 2];
  const u = Math.max(sw / 0.9, 20);
  const sk = build(pose, a, u);
  const idx = { la: [I.sh, I.el, I.wr], ra: [J.sh, J.el, J.wr], ll: [I.hp, I.kn, I.an], rl: [J.hp, J.kn, J.an] };
  const colors = {}; let sum = 0, n = 0, worst = null, legsMissing = false;
  for (const [side, k, name] of SEGS) {
    const isLeg = side[1] === "l";
    if (isLeg && pose.up) continue;
    const [i0, i1, i2] = idx[side], A = P[k === 0 ? i0 : i1], B = P[k === 0 ? i1 : i2];
    if (A[2] < 0.5 || B[2] < 0.5) { if (isLeg) legsMissing = true; continue; }
    const diff = wrap(ang(A, B) - pose[side][k]);
    const s = Math.max(0, 1 - diff / 50);
    colors["d"+side] = Math.max(colors["d"+side] || 0, diff);
    colors[side] = colors["d"+side] < 22 ? "#4cd964" : colors["d"+side] < 40 ? "#ffcc00" : "#ff4d4d";
    sum += s; n++;
    if (!worst || diff > worst.diff) worst = { diff, side, k, name, A, B, T: sk[side][k + 1], S: sk[side][k] };
  }
  if (n < (pose.up ? 3 : 5)) return { sk, a, u, colors, found: true, score: 0, n, legsMissing };
  return { sk, a, u, colors, found: true, score: sum / n, worst, n, legsMissing, maxDiff: worst.diff };
}

function advice(e) {
  const w = e.worst, cv = [w.B[0] - w.A[0], w.B[1] - w.A[1]], tv = [w.T[0] - w.S[0], w.T[1] - w.S[1]];
  const nv = (v) => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l]; };
  const d = nv(tv).map((x, i) => x - nv(cv)[i]);
  const side = w.side[0] === "l" ? "يسار الشاشة" : "يمين الشاشة";
  const part = w.side[1] === "a" ? (w.k ? "الساعد" : "الذراع") : (w.k ? "الساق" : "الفخذ");
  let verb;
  if (Math.abs(d[1]) > Math.abs(d[0])) verb = d[1] < 0 ? "ارفعه" : "نزّله";
  else verb = d[0] > 0 ? "حرّكه نحو اليمين" : "حرّكه نحو اليسار";
  return `${part} (${side}): ${verb}`;
}

function frame(now) {
  detect(now);
  const cw = ov.width, ch = ov.height; ctx.clearRect(0, 0, cw, ch);
  const e = evaluate(), pose = POSES[cur];
  let matched = false;
  if (!e.found) {
    say("قف داخل الإطار ليراك الذكاء الاصطناعي"); setScore(0, "ابحث عن جسمك…");
    if (!hideGuide) drawSkel(ctx, build(pose, e.a, e.u), pose, e.u, null, 0.55);
    dbg.detected = false; resetMatch();
  } else {
    dbg.detected = true;
    if (!hideGuide) drawSkel(ctx, e.sk, pose, e.u, e.colors, 0.6);
    if (e.legsMissing && !pose.up) { say("ابتعد قليلا ليظهر جسمك كله"); setScore(0, "الجسم غير كامل"); resetMatch(); }
    else if (!e.n || e.score === 0 && e.n < (pose.up ? 3 : 5)) { say(pose.up ? "أظهر كتفيك وذراعيك" : "أظهر جسمك كله"); setScore(0, "…"); resetMatch(); }
    else {
      const pct = Math.round(e.score * 100);
      matched = e.score >= 0.82 && e.maxDiff <= 35;
      setScore(pct, matched ? "مطابق! 🎉" : pct + "%");
      say(matched ? (autoOn ? "ممتاز، ثبت مكانك…" : "ممتاز! اضغط للتصوير") : advice(e));
    }
  }
  dbg.score = e.score ? Math.round(e.score * 100) : 0; dbg.matched = matched;
  // auto capture
  const t = performance.now();
  if (matched && autoOn && t > cooldown) {
    if (!matchSince) matchSince = t;
    if (!counting && t - matchSince > 1000) { counting = t; }
    if (counting) {
      const left = 3 - Math.floor((t - counting) / 800);
      if (left <= 0) { cancelCount(); shoot(); } else { $("count").style.display = "flex"; $("count").textContent = left; }
    }
  } else if (!matched) resetMatch();
  requestAnimationFrame(frame);
}
function setScore(p, txt) {
  const b = $("bar").firstElementChild; b.style.width = p + "%"; b.style.background = p >= 82 ? "#4cd964" : p >= 60 ? "#ffcc00" : "#e0524a";
  $("score").firstChild.textContent = txt + " ";
}

/* ---------- Capture ---------- */
let lastBlob = null, lastUrl = null;
function shoot() {
  if (!video.videoWidth) return;
  const c = document.createElement("canvas"); c.width = video.videoWidth; c.height = video.videoHeight;
  const k = c.getContext("2d");
  if (facing === "user") { k.translate(c.width, 0); k.scale(-1, 1); }
  k.drawImage(video, 0, 0);
  cooldown = performance.now() + 4000; dbg.shots++;
  const f = $("flash"); f.style.opacity = 0.9; setTimeout(() => (f.style.opacity = 0), 60);
  c.toBlob((b) => {
    lastBlob = b; if (lastUrl) URL.revokeObjectURL(lastUrl); lastUrl = URL.createObjectURL(b);
    $("thumb").style.backgroundImage = `url(${lastUrl})`; $("vimg").src = lastUrl; $("view").style.display = "flex";
  }, "image/jpeg", 0.93);
}
$("shutter").onclick = shoot;
$("thumb").onclick = () => { if (lastUrl) $("view").style.display = "flex"; };
$("close").onclick = () => ($("view").style.display = "none");
$("save").onclick = () => { const a = document.createElement("a"); a.href = lastUrl; a.download = "pose-" + Date.now() + ".jpg"; a.click(); };
$("share").onclick = async () => {
  const f = new File([lastBlob], "pose.jpg", { type: "image/jpeg" });
  if (navigator.canShare && navigator.canShare({ files: [f] })) { try { await navigator.share({ files: [f] }); } catch (e) {} } else $("save").click();
};
$("auto").onclick = () => { autoOn = !autoOn; $("auto").style.opacity = autoOn ? 1 : 0.5; $("auto").textContent = autoOn ? "⏱ تلقائي" : "✋ يدوي"; resetMatch(); };
$("hide").onclick = () => { hideGuide = !hideGuide; $("hide").style.opacity = hideGuide ? 0.5 : 1; };

/* ---------- Start ---------- */
$("start").onclick = async () => {
  const btn = $("start"); btn.style.display = "none"; $("prog").style.display = "block";
  try {
    $("status").textContent = "تشغيل الكاميرا…"; await startCam();
    $("status").textContent = "تحميل الذكاء الاصطناعي (مرة واحدة فقط)…"; await loadModel();
    $("msg").style.display = "none"; requestAnimationFrame(frame);
  } catch (e) {
    $("prog").style.display = "none"; btn.style.display = ""; btn.textContent = "حاول مرة أخرى";
    $("status").textContent = e && e.name === "NotAllowedError" ? "لازم تسمح للتطبيق باستعمال الكاميرا من إعدادات المتصفح." : "وقع خطأ: " + (e && e.message ? e.message : e);
  }
};
