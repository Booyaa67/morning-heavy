import { LOGOS } from './logos.js';
const ART_WIDTH = 240;
const ART_HEIGHT = 120;
const ART_BYTES = (ART_WIDTH * ART_HEIGHT) / 8;


async function getDailyQuoteAndArtPrompt(env, forceRefresh = false) {
  const todayKey = new Date().toISOString().slice(0, 10);
  const kvKey = "daily:quote:" + todayKey;

  if (!forceRefresh && env.KV) {
    const cached = await env.KV.get(kvKey, "json");
    if (cached && cached.text && cached.artPrompt) return cached;
  }

  const aiRes = await env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
    messages: [
      {
        role: "system",
        content: "Return ONLY valid JSON with three string keys: \"text\" (a fresh, concise morning reflection or timeless wisdom quote under 160 characters), \"cite\" (author or short source, ASCII only), and \"artPrompt\" (a concrete 4-to-7 word visual scene that symbolizes the quote, e.g. \"calm stream winding between pine hills\"). No markdown, no extra text."
      },
      {
        role: "user",
        content: "Create a unique morning reflection and matching minimalist visual scene for " + todayKey + "."
      }
    ],
    max_tokens: 180
  });

  let parsed = null;
  try {
    const raw = (aiRes?.response || "").trim().replace(/^```json\s*/i, "").replace(/```$/, "");
    parsed = JSON.parse(raw);
  } catch (_) {}

  if (!parsed || !parsed.text || !parsed.artPrompt) {
    parsed = {
      text: "Begin slowly; clarity arrives when the mind stops rushing ahead of the morning.",
      cite: "Morning Heavy - Daily Reflection",
      artPrompt: "calm river with rising sun over rolling hills"
    };
  }

  if (env.KV) {
    await env.KV.put(kvKey, JSON.stringify(parsed), { expirationTtl: 86400 * 2 });
  }
  return parsed;
}

async function generateDailyBitmap(env, forceRefresh = false) {
  const buf = new Uint8Array(ART_BYTES);
  const setPixel = (x, y) => {
    const ix = Math.round(x), iy = Math.round(y);
    if (ix < 0 || ix >= ART_WIDTH || iy < 0 || iy >= ART_HEIGHT) return;
    buf[iy * (ART_WIDTH / 8) + (ix >> 3)] |= (0x80 >> (ix & 7));
  };

  const clearPixel = (x, y) => {
    const ix = Math.round(x), iy = Math.round(y);
    if (ix < 0 || ix >= ART_WIDTH || iy < 0 || iy >= ART_HEIGHT) return;
    buf[iy * (ART_WIDTH / 8) + (ix >> 3)] &= ~(0x80 >> (ix & 7));
  };

  const drawLine = (x0, y0, x1, y1, thickness = 2) => {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let i = 0; i <= steps; i++) {
      const x = x0 + ((x1 - x0) * i) / steps;
      const y = y0 + ((y1 - y0) * i) / steps;
      for (let t = 0; t < thickness; t++) {
        setPixel(x, y + t);
        setPixel(x + t, y);
      }
    }
  };

  const drawCircle = (cx, cy, r, thickness = 2, startA = 0, endA = 2 * Math.PI) => {
    const steps = Math.max(Math.round(2 * Math.PI * r), 48);
    for (let i = 0; i <= steps; i++) {
      const a = startA + ((endA - startA) * i) / steps;
      for (let dr = 0; dr < thickness; dr++) {
        setPixel(cx + (r + dr) * Math.cos(a), cy + (r + dr) * Math.sin(a));
      }
    }
  };

  const drawCurve = (fn, xStart, xEnd, thickness = 2) => {
    for (let x = xStart; x <= xEnd; x += 0.5) {
      const y = fn(x);
      for (let t = 0; t < thickness; t++) {
        setPixel(x, y + t);
      }
    }
  };

  const drawBird = (x, y, s = 5) => {
    drawLine(x - s, y, x - s * 0.3, y - s * 0.5, 1);
    drawLine(x - s * 0.3, y - s * 0.5, x, y, 1);
    drawLine(x, y, x + s * 0.3, y - s * 0.5, 1);
    drawLine(x + s * 0.3, y - s * 0.5, x + s, y, 1);
  };

  const drawStar = (cx, cy, r = 4) => {
    drawLine(cx - r, cy, cx + r, cy, 1);
    drawLine(cx, cy - r, cx, cy + r, 1);
    drawLine(cx - r * 0.5, cy - r * 0.5, cx + r * 0.5, cy + r * 0.5, 1);
    drawLine(cx - r * 0.5, cy + r * 0.5, cx + r * 0.5, cy - r * 0.5, 1);
  };

  const drawPine = (cx, baseY, h) => {
    drawLine(cx, baseY - h, cx, baseY, 2);
    const tiers = 4;
    for (let i = 0; i < tiers; i++) {
      const ty = baseY - h + (i * h) / (tiers + 0.6);
      const tw = 8 + i * 6;
      const th = h / tiers + 4;
      drawLine(cx, ty, cx - tw, ty + th, 2);
      drawLine(cx, ty, cx + tw, ty + th, 2);
      drawLine(cx - tw, ty + th, cx + tw, ty + th, 1);
    }
  };

  const dailyPair = typeof getDailyQuoteAndArtPrompt === "function"
    ? await getDailyQuoteAndArtPrompt(env, forceRefresh)
    : { artPrompt: "calm river with rising sun over rolling hills" };
  const prompt = String(dailyPair?.artPrompt || "").toLowerCase();

  // Generate custom line-art directly from the quote's artPrompt via Workers AI
  let drewAiArt = false;
  if (env.AI && prompt.length > 0) {
    try {
      const aiRes = await env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
        messages: [
          {
            role: "system",
            content: "Output ONLY raw SVG primitive tags (<line>, <circle>, <rect>) in a 240x120 coordinate space (x: 10..230, y: 10..110). Use 6 to 14 simple tags. No markdown, no prose, no <svg> wrapper."
          },
          {
            role: "user",
            content: "Draw a clean black-and-white line-art illustration of: " + prompt
          }
        ],
        max_tokens: 350
      });
      const svg = String(aiRes?.response || "");
      let count = 0;

      // <line x1="" y1="" x2="" y2="" />
      for (const m of svg.matchAll(/<line\b[^>]*>/gi)) {
        const tag = m[0];
        const x1 = parseFloat((tag.match(/x1="([^"]+)"/i) || [])[1]);
        const y1 = parseFloat((tag.match(/y1="([^"]+)"/i) || [])[1]);
        const x2 = parseFloat((tag.match(/x2="([^"]+)"/i) || [])[1]);
        const y2 = parseFloat((tag.match(/y2="([^"]+)"/i) || [])[1]);
        if ([x1, y1, x2, y2].every(Number.isFinite)) {
          drawLine(x1, y1, x2, y2, 2);
          count++;
        }
      }

      // <circle cx="" cy="" r="" />
      for (const m of svg.matchAll(/<circle\b[^>]*>/gi)) {
        const tag = m[0];
        const cx = parseFloat((tag.match(/cx="([^"]+)"/i) || [])[1]);
        const cy = parseFloat((tag.match(/cy="([^"]+)"/i) || [])[1]);
        const r = parseFloat((tag.match(/r="([^"]+)"/i) || [])[1]);
        if ([cx, cy, r].every(Number.isFinite) && r > 0) {
          drawCircle(cx, cy, r, 2);
          count++;
        }
      }

      // <rect x="" y="" width="" height="" />
      for (const m of svg.matchAll(/<rect\b[^>]*>/gi)) {
        const tag = m[0];
        const x = parseFloat((tag.match(/\bx="([^"]+)"/i) || [])[1]);
        const y = parseFloat((tag.match(/\by="([^"]+)"/i) || [])[1]);
        const w = parseFloat((tag.match(/width="([^"]+)"/i) || [])[1]);
        const h = parseFloat((tag.match(/height="([^"]+)"/i) || [])[1]);
        if ([x, y, w, h].every(Number.isFinite) && w > 0 && h > 0) {
          drawLine(x, y, x + w, y, 2);
          drawLine(x + w, y, x + w, y + h, 2);
          drawLine(x + w, y + h, x, y + h, 2);
          drawLine(x, y + h, x, y, 2);
          count++;
        }
      }

      if (count >= 4) {
        drewAiArt = true;
      }
    } catch (_) {}
  }

  if (drewAiArt) {
    return buf;
  }

  let scene = "river";
  if (prompt.includes("sail") || prompt.includes("ocean") || prompt.includes("sea")) scene = "sailboat";
  else if (prompt.includes("coffee") || prompt.includes("cup") || prompt.includes("tea")) scene = "coffee";
  else if (prompt.includes("moon") || prompt.includes("star") || prompt.includes("night")) scene = "moon";
  else if (prompt.includes("pine") || prompt.includes("tree") || prompt.includes("forest")) scene = "pines";
  else if (prompt.includes("mountain") || prompt.includes("peak")) scene = "mountains";
  else if (prompt.includes("river") || prompt.includes("hill")) scene = "river";
  else {
    const dayIdx = Math.floor(Date.now() / 86400000) % 6;
    scene = ["river", "mountains", "sailboat", "pines", "coffee", "moon"][dayIdx];
  }



  if (scene === "river") {
    // Rising sun behind hills
    const sx = 120, sy = 56, sr = 22;
    drawCircle(sx, sy, sr, 2, Math.PI, 2 * Math.PI);
    for (let a = -0.9; a <= 0.9; a += 0.3) {
      const ang = -Math.PI / 2 + a * 1.4;
      drawLine(sx + (sr + 6) * Math.cos(ang), sy + (sr + 6) * Math.sin(ang),
               sx + (sr + 14) * Math.cos(ang), sy + (sr + 14) * Math.sin(ang), 1);
    }
    drawBird(62, 26, 6);
    drawBird(78, 34, 4);
    drawBird(178, 28, 5);

    // Distant rolling hills
    drawCurve((x) => 60 + Math.sin(x * 0.032) * 11 - Math.cos(x * 0.015) * 6, 16, 224, 2);
    // Closer left and right banks
    drawCurve((x) => 76 + (x - 16) * 0.25 + Math.sin(x * 0.06) * 4, 16, 108, 2);
    drawCurve((x) => 76 + (224 - x) * 0.25 + Math.sin(x * 0.06) * 4, 132, 224, 2);

    // Winding calm river edges
    drawCurve((y) => 112 - (y - 68) * 0.72 + Math.sin(y * 0.14) * 5, 68, 112, 1);
    drawCurve((y) => 128 + (y - 68) * 0.72 + Math.sin(y * 0.14) * 5, 68, 112, 1);
    // Gentle river ripples
    for (const [ry, x1, x2] of [[78, 108, 132], [86, 98, 124], [95, 112, 146], [104, 86, 130], [108, 138, 162]]) {
      drawLine(x1, ry, x2, ry, 1);
    }
    // Crisp horizon base
    drawLine(16, 112, 224, 112, 1);
  } else if (scene === "mountains") {
    drawCircle(120, 58, 20, 2, Math.PI, 2 * Math.PI);
    drawBird(68, 28, 5);
    drawBird(172, 34, 4);
    // Peaks
    drawLine(20, 96, 78, 42, 2);
    drawLine(78, 42, 128, 96, 2);
    drawLine(98, 96, 152, 34, 2);
    drawLine(152, 34, 220, 96, 2);
    // Ridge shading lines
    drawLine(78, 42, 66, 62, 1);
    drawLine(152, 34, 136, 58, 1);
    drawLine(152, 34, 168, 60, 1);
    drawLine(16, 96, 224, 96, 2);
    drawLine(40, 104, 200, 104, 1);
  } else if (scene === "sailboat") {
    drawCircle(156, 62, 18, 2, Math.PI, 2 * Math.PI);
    drawLine(16, 76, 224, 76, 2);
    // Hull & sails
    drawLine(72, 74, 118, 74, 2);
    drawLine(76, 82, 114, 82, 2);
    drawLine(72, 74, 76, 82, 2);
    drawLine(118, 74, 114, 82, 2);
    drawLine(95, 74, 95, 24, 2);
    drawLine(95, 26, 72, 68, 2);
    drawLine(72, 68, 95, 68, 1);
    drawLine(95, 34, 116, 68, 2);
    drawLine(95, 68, 116, 68, 1);
    // Ocean wave dashes
    for (const [wy, x1, x2] of [[88, 30, 82], [88, 138, 198], [97, 56, 128], [97, 158, 210], [105, 80, 160]]) {
      drawLine(x1, wy, x2, wy, 1);
    }
  } else if (scene === "pines") {
    drawCircle(180, 36, 14, 2);
    drawCurve((x) => 94 + Math.sin(x * 0.025) * 9, 16, 224, 2);
    drawPine(74, 92, 54);
    drawPine(120, 88, 66);
    drawPine(162, 92, 46);
    drawLine(16, 108, 224, 108, 1);
  } else if (scene === "coffee") {
    // Saucer
    drawLine(72, 96, 168, 96, 2);
    drawLine(86, 103, 154, 103, 2);
    // Cup
    drawLine(88, 52, 152, 52, 2);
    drawLine(88, 52, 96, 94, 2);
    drawLine(152, 52, 144, 94, 2);
    drawLine(96, 94, 144, 94, 2);
    // Handle
    drawCircle(150, 72, 12, 2, -Math.PI / 2, Math.PI / 2);
    // Steam curls
    for (const sx of [106, 120, 134]) {
      drawCurve((y) => sx + Math.sin(y * 0.25) * 4, 22, 44, 1);
    }
  } else {
    // Crescent moon & stars over hill
    drawCircle(148, 42, 16, 2);
    for (let x = 136; x <= 172; x++) {
      for (let y = 24; y <= 60; y++) {
        if ((x - 156) ** 2 + (y - 38) ** 2 <= 15 ** 2) clearPixel(x, y);
      }
    }
    drawStar(58, 30, 5);
    drawStar(92, 48, 4);
    drawStar(188, 56, 4);
    drawStar(72, 66, 3);
    drawCurve((x) => 86 + Math.sin(x * 0.025) * 14, 16, 224, 2);
    drawLine(16, 108, 224, 108, 1);
  }

  return buf;
}



function to12Hour(hhmm) {
  if (!hhmm || !hhmm.includes(":")) return "";
  const [hStr, mStr] = hhmm.split(":");
  let h = parseInt(hStr, 10);
  if (Number.isNaN(h)) return hhmm;
  const suffix = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return `${h}:${mStr} ${suffix}`;
}

async function getWeatherSummary(env, request) {
  const lat = Number(request?.cf?.latitude ?? 35.58);
  const lon = Number(request?.cf?.longitude ?? -80.81);
  const city = request?.cf?.city || "";
  const kvKey = `daily:weather:v2:${lat.toFixed(1)}:${lon.toFixed(1)}:${new Date().toISOString().slice(0, 13)}`;
  if (env.KV) {
    const cached = await env.KV.get(kvKey, "json");
    if (cached) return cached;
  }

  const apiUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min,sunrise,sunset&temperature_unit=fahrenheit&timezone=auto&forecast_days=1`;

  const wmo = {
    0: "Clear", 1: "Mainly Clear", 2: "Partly Cloudy", 3: "Overcast",
    45: "Fog", 48: "Fog", 51: "Drizzle", 53: "Drizzle", 55: "Drizzle",
    61: "Light Rain", 63: "Rain", 65: "Heavy Rain",
    71: "Light Snow", 73: "Snow", 75: "Heavy Snow",
    80: "Showers", 81: "Showers", 82: "Heavy Showers", 95: "Thunderstorm"
  };

  try {
    const res = await fetch(apiUrl);
    const data = await res.json();
    const out = {
      city,
      temp: Math.round(data.current.temperature_2m),
      cond: wmo[data.current.weather_code] || "Clear",
      high: Math.round(data.daily.temperature_2m_max[0]),
      low: Math.round(data.daily.temperature_2m_min[0]),
      sunrise: to12Hour((data.daily.sunrise[0] || "").slice(11, 16)),
      sunset: to12Hour((data.daily.sunset[0] || "").slice(11, 16)),
      dateLabel: new Date().toLocaleDateString("en-US", {
        weekday: "long",
        month: "short",
        day: "numeric",
        timeZone: data.timezone || request?.cf?.timezone || "America/New_York"
      })
    };
    if (env.KV) {
      await env.KV.put(kvKey, JSON.stringify(out), { expirationTtl: 3600 });
    }
    return out;
  } catch (_) {
    return { city: "", temp: null, cond: "", high: null, low: null, sunrise: "", sunset: "" };
  }
}

// --- Passwordless Magic-Link Auth Helpers (Resend + Cloudflare KV) ---
function parseCookie(request, name) {
  const cookieHeader = request.headers.get("Cookie") || "";
  for (const part of cookieHeader.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

function generateToken(bytes = 32) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function getSessionUser(request, env) {
  const token = parseCookie(request, "mh_session");
  if (!token || !env.SCHEDULES) return null;
  const raw = await env.SCHEDULES.get("session:" + token);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}


const FREE_LIMITS = { chat: 3, advice: 1 };

function todayUtcKey() {
  return new Date().toISOString().slice(0, 10);
}

async function getUserRecord(email, env) {
  const norm = String(email || "").trim().toLowerCase();
  const defaults = { tier: "free", e1001Owner: false, shopifyCustomerId: null };
  if (!norm || !env.SCHEDULES) return defaults;
  try {
    const rec = await env.SCHEDULES.get("user:" + norm, "json");
    if (!rec || typeof rec !== "object") return defaults;
    return {
      tier: rec.tier === "club_member" ? "club_member" : "free",
      e1001Owner: Boolean(rec.e1001Owner),
      shopifyCustomerId: rec.shopifyCustomerId || null,
    };
  } catch {
    return defaults;
  }
}

async function getDailyUsage(email, env) {
  const norm = String(email || "").trim().toLowerCase();
  const defaults = { chat: 0, advice: 0 };
  if (!norm || !env.SCHEDULES) return defaults;
  try {
    const rec = await env.SCHEDULES.get("usage:" + norm + ":" + todayUtcKey(), "json");
    if (!rec || typeof rec !== "object") return defaults;
    return {
      chat: Number(rec.chat) || 0,
      advice: Number(rec.advice) || 0,
    };
  } catch {
    return defaults;
  }
}

async function checkAndIncrementQuota(email, feature, env) {
  const norm = String(email || "").trim().toLowerCase();
  const record = await getUserRecord(norm, env);
  const isUnlimited = record.tier === "club_member" || record.e1001Owner === true;
  if (isUnlimited) {
    return { ok: true, isUnlimited: true, record, usage: null, response: null };
  }
  const limit = FREE_LIMITS[feature] ?? 0;
  const usage = await getDailyUsage(norm, env);
  const current = Number(usage[feature]) || 0;
  if (current >= limit) {
    const label = feature === "chat" ? "Luna AI Coach messages" : "AI Action Protocols";
    return {
      ok: false,
      isUnlimited: false,
      record,
      usage,
      response: new Response(JSON.stringify({
        ok: false,
        code: "QUOTA_EXCEEDED",
        feature,
        limit,
        used: current,
        error: `You have used your ${limit} free daily ${label}. Become a Club Member (or pair an E1001) for unlimited access.`,
      }), { status: 402, headers: { "Content-Type": "application/json" } }),
    };
  }
  usage[feature] = current + 1;
  if (env.SCHEDULES) {
    await env.SCHEDULES.put(
      "usage:" + norm + ":" + todayUtcKey(),
      JSON.stringify(usage),
      { expirationTtl: 86400 * 2 }
    );
  }
  return { ok: true, isUnlimited: false, record, usage, response: null };
}

async function verifyShopifyWebhook(rawBody, hmacHeader, secret) {
  if (!hmacHeader || !secret) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(rawBody));
  const computed = btoa(String.fromCharCode(...new Uint8Array(sig)));
  return computed === hmacHeader.trim();
}

async function requireAuth(request, env) {
  const user = await getSessionUser(request, env);
  if (!user) {
    return {
      user: null,
      response: new Response(
        JSON.stringify({ ok: false, error: "Please sign in to use this feature.", code: "AUTH_REQUIRED" }),
        { status: 401, headers: { "Content-Type": "application/json" } }
      ),
    };
  }
  return { user, response: null };
}

async function sendMagicLinkEmail(env, toEmail, magicUrl) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + env.RESEND_API_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: env.RESEND_FROM_EMAIL || "Morning Heavy <login@auth.morningheavy.com>",
      to: [toEmail],
      subject: "Your Morning Heavy sign-in link",
      html: `<div style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #0f172a;">
        <h2 style="margin-top: 0;">Sign in to Morning Heavy</h2>
        <p>Click the button below to sign in. This link expires in 15 minutes and can only be used once.</p>
        <p style="margin: 24px 0;">
          <a href="${magicUrl}" style="background: #0ea5e9; color: #ffffff; text-decoration: none; padding: 12px 20px; border-radius: 8px; font-weight: 600; display: inline-block;">Sign In</a>
        </p>
        <p style="font-size: 13px; color: #64748b;">If you did not request this link, you can safely ignore this email.</p>
      </div>`,
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error("Resend error " + res.status + ": " + errText);
  }
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      const bitmap = await generateDailyBitmap(env);
      if (env.SCHEDULES) {
        await env.SCHEDULES.put('daily:art:v2', bitmap.buffer, { expirationTtl: 172800 });
      }
    })());
  },
  async fetch(request, env) {
    const url = new URL(request.url);

    // Helper: Safely parse text from Workers AI regardless of return schema
    function extractAiText(result) {
      if (!result) return '';
      if (typeof result === 'string') return result;
      if (typeof result.response === 'string') return result.response;
      if (Array.isArray(result.choices) && result.choices[0]?.message?.content) {
        return result.choices[0].message.content;
      }
      return JSON.stringify(result);
    }

    // --- Relay Publish (called by the web app) ---
    // --- Auth: Request Magic Link ---
    if (request.method === 'POST' && url.pathname === '/api/auth/request-link') {
      try {
        const body = await request.json();
        const email = String(body.email || "").trim().toLowerCase();
        if (!email || !email.includes("@")) {
          return new Response(JSON.stringify({ ok: false, error: "Please enter a valid email address." }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (!env.RESEND_API_KEY) {
          return new Response(JSON.stringify({ ok: false, error: "RESEND_API_KEY is not configured." }), {
            status: 500,
            headers: { "Content-Type": "application/json" },
          });
        }
        const token = generateToken(24);
        await env.SCHEDULES.put(
          "magic:" + token,
          JSON.stringify({ email, createdAt: Date.now() }),
          { expirationTtl: 900 }
        );
        const magicUrl = url.origin + "/api/auth/verify?token=" + encodeURIComponent(token);
        await sendMagicLinkEmail(env, email, magicUrl);
        return new Response(JSON.stringify({ ok: true, message: "Check your email for a sign-in link." }), {
          headers: { "Content-Type": "application/json" },
        });
      } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: err.message || "Failed to send link." }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        });
      }
    }

    // --- Auth: Verify Magic Link & Set Session Cookie ---
    if (request.method === 'GET' && url.pathname === '/api/auth/verify') {
      const token = url.searchParams.get("token") || "";
      if (!token) return new Response("Missing token.", { status: 400 });
      const raw = await env.SCHEDULES.get("magic:" + token);
      if (!raw) {
        return new Response("This sign-in link is invalid or has expired. Please request a new one.", { status: 400 });
      }
      await env.SCHEDULES.delete("magic:" + token);
      const { email } = JSON.parse(raw);
      const userKey = "user:" + email;
      let user = await env.SCHEDULES.get(userKey, "json");
      if (!user) {
        user = { email, role: "user", createdAt: new Date().toISOString() };
        await env.SCHEDULES.put(userKey, JSON.stringify(user));
      }
      const sessionToken = generateToken(32);
      const sessionData = { email: user.email, role: user.role || "user", createdAt: Date.now() };
      await env.SCHEDULES.put("session:" + sessionToken, JSON.stringify(sessionData), {
        expirationTtl: 60 * 60 * 24 * 30,
      });
      return new Response(null, {
        status: 302,
        headers: {
          Location: "/",
          "Set-Cookie": `mh_session=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000`,
        },
      });
    }

    // --- Shopify Webhook: Automatic Club Member & E1001 Entitlements ---
    if (request.method === 'POST' && url.pathname === '/api/shopify/webhook') {
      const secret = env.SHOPIFY_WEBHOOK_SECRET || "";
      const hmac = request.headers.get("X-Shopify-Hmac-Sha256") || "";
      const topic = request.headers.get("X-Shopify-Topic") || "";
      const rawBody = await request.text();

      const valid = await verifyShopifyWebhook(rawBody, hmac, secret);
      if (!valid) {
        return new Response(JSON.stringify({ ok: false, error: "Invalid HMAC signature" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }

      let payload;
      try {
        payload = JSON.parse(rawBody);
      } catch {
        return new Response(JSON.stringify({ ok: false, error: "Invalid JSON" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }

      const email = String(payload.email || (payload.customer && payload.customer.email) || "").trim().toLowerCase();
      if (!email || !env.SCHEDULES) {
        return new Response(JSON.stringify({ ok: true, skipped: true, reason: "No email" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      const existing = await getUserRecord(email, env);
      const items = Array.isArray(payload.line_items) ? payload.line_items : [];
      const hasE1001 = items.some((li) => /e1001/i.test(String(li.title || "") + " " + String(li.sku || "")));
      const hasClub = items.some((li) => /club|member/i.test(String(li.title || "") + " " + String(li.sku || "")));

      const updated = {
        tier: existing.tier,
        e1001Owner: existing.e1001Owner,
        shopifyCustomerId: (payload.customer && payload.customer.id) ? String(payload.customer.id) : existing.shopifyCustomerId,
      };

      if (topic === "orders/paid" || topic === "orders/create") {
        if (hasE1001) updated.e1001Owner = true;
        if (hasClub) updated.tier = "club_member";
      } else if (topic === "orders/cancelled" || topic === "refunds/create") {
        if (hasClub && !updated.e1001Owner) updated.tier = "free";
      }

      await env.SCHEDULES.put("user:" + email, JSON.stringify(updated));
      return new Response(JSON.stringify({ ok: true, email, topic, updated }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    // --- Auth: Current User ---
    if (request.method === 'GET' && url.pathname === '/api/auth/me') {
      const user = await getSessionUser(request, env);
      let enrichedUser = user;
      if (user && user.email) {
        const record = await getUserRecord(user.email, env);
        const usage = await getDailyUsage(user.email, env);
        enrichedUser = {
          ...user,
          tier: record.tier,
          e1001Owner: record.e1001Owner,
          shopifyCustomerId: record.shopifyCustomerId,
          usage: {
            chat: usage.chat,
            advice: usage.advice,
            limits: FREE_LIMITS,
          },
        };
      }
      return new Response(JSON.stringify({ ok: Boolean(enrichedUser), user: enrichedUser }), {
        status: user ? 200 : 401,
        headers: { "Content-Type": "application/json" },
      });
    }

    // --- Auth: Logout ---
    if (request.method === 'POST' && url.pathname === '/api/auth/logout') {
      const token = parseCookie(request, "mh_session");
      if (token) await env.SCHEDULES.delete("session:" + token);
      return new Response(JSON.stringify({ ok: true }), {
        headers: {
          "Content-Type": "application/json",
          "Set-Cookie": "mh_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0",
        },
      });
    }

    if (request.method === 'POST' && url.pathname === '/api/relay/publish') {
      try {
        if (!env.SCHEDULES) {
          return new Response(JSON.stringify({ error: "KV binding 'SCHEDULES' is missing in settings." }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' }
          });
        }

        const body = await request.json();
        const code = String(body.code || '').trim();

        if (!/^\d{6}$/.test(code)) {
          return new Response(JSON.stringify({ error: 'Code must be 6 digits' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' }
          });
        }

        const payload = JSON.stringify({
          ...body,
          updatedAt: new Date().toISOString()
        });

        // Store for 7 days (604800 seconds) so old codes clean up automatically
        await env.SCHEDULES.put(`code:${code}`, payload, { expirationTtl: 604800 });

        return new Response(JSON.stringify({ ok: true, code }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          }
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: 'Invalid JSON payload' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    }

    // --- Relay Pull (polled by the E1001) ---
    if (request.method === 'GET' && url.pathname === '/api/relay/pull') {
      const isBrowser = Boolean(
        request.headers.get("Sec-Fetch-Mode") ||
        request.headers.get("Sec-Fetch-Site") ||
        request.headers.get("Origin") ||
        (request.headers.get("Referer") || "").includes(url.host)
      );
      if (isBrowser) {
        const auth = await requireAuth(request, env);
        if (auth.response) return auth.response;
      }
      if (!env.SCHEDULES) {
        return new Response(JSON.stringify({ error: "KV binding 'SCHEDULES' is missing in settings." }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      const code = String(url.searchParams.get('code') || '').trim();

      if (!/^\d{6}$/.test(code)) {
        return new Response(JSON.stringify({ error: 'Missing or invalid 6-digit code' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      const data = await env.SCHEDULES.get(`code:${code}`);
      if (!data) {
        return new Response(JSON.stringify({ error: 'No schedule found for that code' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      return new Response(data, {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*'
        }
      });
    }

    // Stateless Edge Endpoint: Serves .ics with true HTTP text/calendar headers (zero storage)

    if (url.pathname === "/api/night-shift" && request.method === "POST") {
      try {
        const body = await request.json();
        const logText = (body && typeof body.logText === "string") ? body.logText.trim() : "";
        const previousLog = (body && typeof body.previousLog === "string") ? body.previousLog.trim() : "";

        if (!logText) {
          return new Response(JSON.stringify({ error: "Please enter what you did today." }), {
            status: 400,
            headers: { "Content-Type": "application/json" }
          });
        }

        const systemPrompt = [
          "You are the witty, science-backed Game Master for \"Night Shift,\" a circadian rhythm text adventure inside Morning Heavy.",
          "The user will describe messy real-world habits (food, caffeine, alcohol, screens, exercise, stress, naps, sunlight).",
          "Translate their day into a playful, vivid, hour-by-hour internal biology story tracking Adenosine, Cortisol, Melatonin, and Core Temp.",
          "Respond ONLY with valid JSON matching this exact schema (no markdown fences, no extra prose):",
          "{",
          "  \"headline\": \"Short punchy 4-6 word title for tonight's run\",",
          "  \"sleepScore\": 0,",
          "  \"morningForecast\": \"1-2 witty sentences describing how they will feel waking up tomorrow\",",
          "  \"timeline\": [",
          "    {",
          "      \"time\": \"e.g. 9:30 PM\",",
          "      \"system\": \"Adenosine | Cortisol | Melatonin | Core Temp\",",
          "      \"event\": \"Short vivid reaction in 1-2 sentences\",",
          "      \"impact\": \"good | neutral | rough\"",
          "    }",
          "  ],",
          "  \"oneHabitTweak\": \"A single, specific, realistic tweak they can replay with to meaningfully improve the night\"",
          "}"
        ].join("\n");

        const userPrompt = previousLog
          ? `Previous day: "${previousLog}"\nNew replayed day with tweak: "${logText}"\nHighlight what improved.`
          : `Today's real log: "${logText}"`;

        const aiResp = await env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt }
          ],
          temperature: 0.7,
          max_tokens: 1000
        });

        let parsed = null;
        if (aiResp && aiResp.response && typeof aiResp.response === "object") {
          parsed = aiResp.response;
        } else {
          const raw =
            (aiResp && typeof aiResp.response === "string") ? aiResp.response :
            (aiResp && aiResp.choices && aiResp.choices[0] && aiResp.choices[0].message && aiResp.choices[0].message.content) ? aiResp.choices[0].message.content :
            JSON.stringify(aiResp || "");
          const match = raw.match(/\{[\s\S]*\}/);
          if (match) {
            parsed = JSON.parse(match[0]);
          } else {
            parsed = { error: "Could not parse story", detail: raw.slice(0, 200) };
          }
        }

        return new Response(JSON.stringify(parsed), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: "Night Shift simulation failed", detail: String(err && err.message || err) }), {
          status: 500,
          headers: { "Content-Type": "application/json" }
        });
      }
    }

    if (url.pathname === '/api/calendar.ics') {
      const bed = url.searchParams.get('bed') || '22:30';
      const wake = url.searchParams.get('wake') || '06:15';
      const caff = url.searchParams.get('caff') !== '0';
      const alc = url.searchParams.get('alc') !== '0';
      const work = url.searchParams.get('work') === '1';
      const nic = url.searchParams.get('nic') === '1';
      const tzOffset = parseInt(url.searchParams.get('tz') || '0', 10);

      const [bedH, bedM] = bed.split(':').map(Number);
      const [wakeH, wakeM] = wake.split(':').map(Number);

      const nowUtc = new Date();
      const userNow = new Date(nowUtc.getTime() - tzOffset * 60000);

      let bedBase = new Date(Date.UTC(
        userNow.getUTCFullYear(),
        userNow.getUTCMonth(),
        userNow.getUTCDate(),
        bedH,
        bedM,
        0
      ));
      if (bedBase.getTime() < userNow.getTime() - 2 * 3600000) {
        bedBase = new Date(bedBase.getTime() + 86400000);
      }

      let wakeBase = new Date(Date.UTC(
        bedBase.getUTCFullYear(),
        bedBase.getUTCMonth(),
        bedBase.getUTCDate(),
        wakeH,
        wakeM,
        0
      ));
      if (wakeBase.getTime() <= bedBase.getTime()) {
        wakeBase = new Date(wakeBase.getTime() + 86400000);
      }

      const schedule = [];
      if (caff) schedule.push({ title: 'Caffeine Cutoff (-10h)', base: bedBase, offset: -600, desc: 'Stop caffeine intake to protect slow-wave deep sleep.' });
      if (alc) schedule.push({ title: 'Last Drink (-4h)', base: bedBase, offset: -240, desc: 'Stop alcohol intake to allow liver clearance before bed.' });
      schedule.push({ title: 'Final Meal (-3.5h)', base: bedBase, offset: -210, desc: 'Conclude meals to allow core temperature to decline.' });
      if (work) schedule.push({ title: 'Finish Intense Exercise (-3h)', base: bedBase, offset: -180, desc: 'Finish intense workouts so core body temperature can drop before sleep.' });
      if (nic) schedule.push({ title: 'Nicotine Cutoff (-3h)', base: bedBase, offset: -180, desc: 'Stop nicotine to avoid REM suppression and elevated heart rate.' });
      schedule.push({ title: 'Taper Fluids (-2h)', base: bedBase, offset: -120, desc: 'Taper heavy fluid intake to prevent middle-of-the-night awakenings.' });
      schedule.push({ title: 'Dim Lights & Screens (-1.5h)', base: bedBase, offset: -90, desc: 'Dim ambient lamps and screens to spur melatonin synthesis.' });
      schedule.push({ title: 'Lights Out', base: bedBase, offset: 0, desc: 'Begin your night sleep window.' });

      schedule.push({ title: 'Sunlight & Water (+10m)', base: wakeBase, offset: 10, desc: 'Drink 16 oz water and view 10-15 min of outdoor morning light (+10m after waking).' });
      schedule.push({ title: 'Morning Movement (+25m)', base: wakeBase, offset: 25, desc: '10-20 min brisk outdoor walk, mobility, or cold rinse (+25m after waking) to elevate core body temperature.' });
      schedule.push({ title: 'Phone Buffer Ends (+45m)', base: wakeBase, offset: 45, desc: 'Screen-free morning buffer complete (+45m after waking); safe to check messages.' });
      if (caff) {
        schedule.push({ title: 'Caffeine & Protein Meal (+90m)', base: wakeBase, offset: 90, desc: 'Residual adenosine cleared (+90m after waking); optimal window for coffee and 30g protein.' });
      } else {
        schedule.push({ title: 'Protein Breakfast (+60m)', base: wakeBase, offset: 60, desc: 'Consume 30g protein (+60m after waking) to anchor peripheral metabolic clocks.' });
      }

      const pad = (n) => (n < 10 ? '0' : '') + n;
      const fmt = (d) =>
        d.getUTCFullYear() +
        pad(d.getUTCMonth() + 1) +
        pad(d.getUTCDate()) +
        'T' +
        pad(d.getUTCHours()) +
        pad(d.getUTCMinutes()) +
        '00';

      const stamp = fmt(userNow);
      const events = schedule.map((item, idx) => {
        const start = new Date(item.base.getTime() + item.offset * 60000);
        const end = new Date(start.getTime() + 15 * 60000);
        return [
          'BEGIN:VEVENT',
          'UID:mh-' + stamp + '-' + idx + '@morningheavy.com',
          'DTSTAMP:' + stamp,
          'SUMMARY:Morning Heavy: ' + item.title,
          'DESCRIPTION:' + item.desc,
          'DTSTART:' + fmt(start),
          'DTEND:' + fmt(end),
          'STATUS:CONFIRMED',
          'BEGIN:VALARM',
          'TRIGGER:-PT10M',
          'ACTION:DISPLAY',
          'DESCRIPTION:Circadian anchor: ' + item.title,
          'END:VALARM',
          'END:VEVENT'
        ].join('\r\n');
      });

      const icsBody = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Morning Heavy//Circadian Rest Companion//EN',
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        events.join('\r\n'),
        'END:VCALENDAR'
      ].join('\r\n');

      return new Response(icsBody, {
        headers: {
          'Content-Type': 'text/calendar; charset=utf-8',
          'Cache-Control': 'no-store'
        }
      });
    }

    // Active Llama model on Workers AI
    const MODEL_ID = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

    // API: Real-Time Morning Quiet-Hours Reading Generator (Zero Storage)
    // Embedded Morning Heavy Logo Assets (no external URL dependency)
    const logoMap = {
      '/favicon.ico': LOGOS.favicon32,
      '/favicon-32.png': LOGOS.favicon32,
      '/logo.png': LOGOS.logo128,
      '/apple-touch-icon.png': LOGOS.apple180,
      '/icon-192.png': LOGOS.icon192,
      '/icon-512.png': LOGOS.icon512,
    };
    if (logoMap[url.pathname] && request.method === 'GET') {
      const bin = Uint8Array.from(atob(logoMap[url.pathname]), c => c.charCodeAt(0));
      return new Response(bin, {
        headers: {
          "Content-Type": "image/png",
          "Cache-Control": "public, max-age=31536000, immutable"
        }
      });
    }

    // PWA Web App Manifest
    if (url.pathname === '/manifest.json' && request.method === 'GET') {
      const manifest = {
        name: "Morning Heavy",
        short_name: "Morning Heavy",
        description: "Circadian Rest Companion & E1001 Dashboard",
        start_url: "/",
        display: "standalone",
        background_color: "#090d16",
        theme_color: "#090d16",
        icons: [
          {
            src: "/icon-192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any maskable"
          },
          {
            src: "/icon-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any maskable"
          }
        ]
      };
      return new Response(JSON.stringify(manifest, null, 2), {
        headers: {
          "Content-Type": "application/manifest+json; charset=utf-8",
          "Cache-Control": "public, max-age=86400"
        }
      });
    }

    // PWA Service Worker (network-first so live data & quotes stay fresh)
    if (url.pathname === '/sw.js' && request.method === 'GET') {
      const sw = `
const CACHE_NAME = 'mh-pwa-v1';
self.addEventListener('install', (e) => {
  self.skipWaiting();
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith('http') || req.url.includes('/api/')) return;
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
`;
      return new Response(sw.trim(), {
        headers: {
          "Content-Type": "application/javascript; charset=utf-8",
          "Cache-Control": "no-cache"
        }
      });
    }

    if (url.pathname === '/api/daily-art/debug' && request.method === 'GET') {
      if (!env.AI) {
        return new Response(JSON.stringify({ ok: false, error: "env.AI binding missing" }), {
          headers: { "Content-Type": "application/json" }
        });
      }
      try {
        const aiRes = await env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
          messages: [
            {
              role: "system",
              content: "Output ONLY raw SVG primitive tags (<line>, <circle>, <rect>) in a 240x120 coordinate space (x: 10..230, y: 10..110). Use 6 to 14 simple tags. No markdown, no prose, no <svg> wrapper."
            },
            {
              role: "user",
              content: "Draw a clean black-and-white line-art illustration of: minimalist sunrise over mountain peaks"
            }
          ],
          max_tokens: 350
        });
        return new Response(JSON.stringify({ ok: true, response: aiRes?.response || aiRes }, null, 2), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: String(err) }), {
          headers: { "Content-Type": "application/json" }
        });
      }
    }

    if (url.pathname === '/reader' && request.method === 'GET') {
      const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Morning Heavy — Book of the Month</title>
  <link rel="icon" type="image/png" href="/favicon-32.png">
  <style>
    :root {
      --bg: #f6f4ef;
      --paper: #fdfcf9;
      --ink: #1e1e1c;
      --muted: #6c6a63;
      --border: #dfdbd0;
      --accent: #2c2b28;
      --font-size: 18px;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--ink);
      font-family: "Georgia", "Iowan Old Style", "Palatino", serif;
      line-height: 1.75;
      -webkit-font-smoothing: antialiased;
    }
    .topbar {
      position: sticky;
      top: 0;
      z-index: 10;
      background: rgba(246, 244, 239, 0.94);
      backdrop-filter: blur(8px);
      border-bottom: 1px solid var(--border);
      padding: 12px 20px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    .brand {
      font-size: 12px;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: var(--muted);
      font-weight: 600;
    }
    .controls { display: flex; align-items: center; gap: 8px; }
    .btn {
      border: 1px solid var(--border);
      background: var(--paper);
      color: var(--ink);
      border-radius: 6px;
      padding: 5px 10px;
      font-size: 13px;
      cursor: pointer;
    }
    .btn:hover { border-color: var(--ink); }
    .container { max-width: 720px; margin: 0 auto; padding: 36px 22px 80px; }
    .header { text-align: center; margin-bottom: 28px; }
    .eyebrow {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 12px;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--muted);
      margin-bottom: 8px;
    }
    h1 { font-size: 32px; font-weight: 500; margin: 0 0 6px; letter-spacing: -0.01em; }
    .author { color: var(--muted); font-style: italic; margin: 0; }
    .week-tabs {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 8px;
      margin: 28px 0 32px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    .tab {
      border: 1px solid var(--border);
      background: var(--paper);
      border-radius: 8px;
      padding: 10px 8px;
      text-align: center;
      cursor: pointer;
      transition: all 0.15s ease;
    }
    .tab.active { background: var(--accent); color: #fff; border-color: var(--accent); }
    .tab.locked { opacity: 0.5; cursor: not-allowed; }
    .tab .w-label { display: block; font-size: 13px; font-weight: 600; }
    .tab .w-meta { display: block; font-size: 11px; opacity: 0.75; margin-top: 2px; }
    .paper {
      background: var(--paper);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 36px 40px;
      box-shadow: 0 1px 3px rgba(0,0,0,0.03);
      font-size: var(--font-size);
    }
    .paper p { margin: 0 0 1.25em; }
    .paper .section-meta {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 12px;
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.08em;
      padding-bottom: 16px;
      margin-bottom: 24px;
      border-bottom: 1px solid var(--border);
      display: flex;
      justify-content: space-between;
    }
    .progress-bar {
      position: fixed;
      top: 0; left: 0; height: 3px; width: 0%;
      background: var(--accent);
      z-index: 20;
      transition: width 0.1s linear;
    }
    .nav-footer {
      display: flex;
      justify-content: space-between;
      margin-top: 24px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    @media (max-width: 600px) {
      .paper { padding: 24px 20px; }
      .week-tabs { grid-template-columns: repeat(2, 1fr); }
    }
  </style>
</head>
<body>
  <div class="progress-bar" id="progressBar"></div>
  <div class="topbar">
    <div style="display:flex;align-items:center;gap:14px;"><a href="/" class="btn" style="text-decoration:none;">← Back</a>
      <img src="/logo.png" alt="Morning Heavy" style="width:22px;height:22px;border-radius:5px;vertical-align:middle;margin:0 8px 0 12px;" /><a href="/" class="brand" style="text-decoration:none;">Morning Heavy · Book Club</a></div>
    <div class="controls">
      <button class="btn" id="fontDown" title="Smaller text">A-</button>
      <button class="btn" id="fontUp" title="Larger text">A+</button>
    </div>
  </div>
  <main class="container">
    <header class="header">
      <div class="eyebrow" id="bookMonth">Loading…</div>
      <h1 id="bookTitle">—</h1>
      <p class="author" id="bookAuthor"></p>
    </header>
    <div class="week-tabs" id="weekTabs"></div>
    <article class="paper" id="readerBody">
      <p style="color: var(--muted); text-align: center;">Loading this week's reading…</p>
    </article>
    <div class="nav-footer">
      <button class="btn" id="prevWeek" style="visibility:hidden">← Previous Week</button>
      <button class="btn" id="nextWeek" style="visibility:hidden">Next Week →</button>
    </div>
  </main>
  <script>
    const MONTH = new URLSearchParams(location.search).get("month") || "2027-01";
    const PREVIEW = new URLSearchParams(location.search).get("preview") ?? "0";
    let bookData = null;
    let activeWeek = Number(localStorage.getItem("botm_week_" + MONTH)) || 1;
    let fontSize = Number(localStorage.getItem("botm_font_size")) || 18;
    document.documentElement.style.setProperty("--font-size", fontSize + "px");

    function formatMonth(ym) {
      const parts = ym.split("-");
      const d = new Date(Number(parts[0]), Number(parts[1]) - 1, 1);
      return d.toLocaleString("en-US", { month: "long", year: "numeric" });
    }
    function escapeHtml(str) {
      const d = document.createElement("div");
      d.textContent = str;
      return d.innerHTML;
    }
    function formatParagraph(p) {
      return escapeHtml(p).replace(/_([^_]+)_/g, "<em>$1</em>");
    }
    function renderTabs() {
      const tabs = document.getElementById("weekTabs");
      tabs.innerHTML = "";
      bookData.weeks.forEach(function (w) {
        const el = document.createElement("button");
        el.className = "tab" + (w.week === activeWeek ? " active" : "") + (!w.unlocked ? " locked" : "");
        const readMins = Math.max(1, Math.round(w.wordCount / 220));
        const label = document.createElement("span");
        label.className = "w-label";
        label.textContent = "Week " + w.week + (w.unlocked ? "" : " 🔒");
        const meta = document.createElement("span");
        meta.className = "w-meta";
        meta.textContent = w.unlocked ? readMins + " min read" : "Unlocks " + w.releaseDate;
        el.appendChild(label);
        el.appendChild(meta);
        if (w.unlocked) el.onclick = function () { selectWeek(w.week); };
        tabs.appendChild(el);
      });
    }
    function renderWeek(weekObj) {
      const body = document.getElementById("readerBody");
      body.innerHTML = "";
      if (!weekObj || !weekObj.unlocked) {
        const p = document.createElement("p");
        p.style.textAlign = "center";
        p.style.color = "var(--muted)";
        p.textContent = "This week unlocks on " + (weekObj ? weekObj.releaseDate : "") + ".";
        body.appendChild(p);
        return;
      }
      const readMins = Math.max(1, Math.round(weekObj.wordCount / 220));
      const metaDiv = document.createElement("div");
      metaDiv.className = "section-meta";
      const left = document.createElement("span");
      left.textContent = "Week " + weekObj.week + " of 4 · " + weekObj.releaseDate;
      const right = document.createElement("span");
      right.textContent = weekObj.wordCount.toLocaleString() + " words · ~" + readMins + " min";
      metaDiv.appendChild(left);
      metaDiv.appendChild(right);
      body.appendChild(metaDiv);

      const paragraphs = (weekObj.text || "").split(String.fromCharCode(10, 10)).filter(Boolean);
      paragraphs.forEach(function (text) {
        const p = document.createElement("p");
        p.innerHTML = formatParagraph(text);
        body.appendChild(p);
      });

      const prevBtn = document.getElementById("prevWeek");
      const nextBtn = document.getElementById("nextWeek");
      const prev = bookData.weeks.find(function (w) { return w.week === activeWeek - 1 && w.unlocked; });
      const next = bookData.weeks.find(function (w) { return w.week === activeWeek + 1 && w.unlocked; });
      prevBtn.style.visibility = prev ? "visible" : "hidden";
      nextBtn.style.visibility = next ? "visible" : "hidden";
      prevBtn.onclick = function () { if (prev) selectWeek(prev.week); };
      nextBtn.onclick = function () { if (next) selectWeek(next.week); };
    }
    function selectWeek(weekNum) {
      activeWeek = weekNum;
      localStorage.setItem("botm_week_" + MONTH, String(weekNum));
      renderTabs();
      renderWeek(bookData.weeks.find(function (w) { return w.week === weekNum; }));
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
    async function loadBook() {
      const url = "/api/botm?month=" + encodeURIComponent(MONTH) + (PREVIEW === "1" ? "&preview=1" : "");
      const res = await fetch(url);
      if (res.status === 401) {
        document.getElementById("readerBody").innerHTML = "<div style='text-align:center;padding:24px 12px;'><p style='color:#991b1b;font-size:16px;margin-bottom:16px;'>Please sign in to read Book of the Month.</p><a href='/' style='display:inline-block;padding:10px 18px;border-radius:8px;background:#0ea5e9;color:#ffffff;text-decoration:none;font-family:-apple-system,sans-serif;font-size:14px;font-weight:600;'>Go to Sign In</a></div>";
        return;
      }
      bookData = await res.json();
      if (!bookData.ok) throw new Error(bookData.error || "Failed to load book");
      document.getElementById("bookMonth").textContent = formatMonth(bookData.month) + " · Book of the Month";
      document.getElementById("bookTitle").textContent = bookData.title;
      document.getElementById("bookAuthor").textContent = "by " + bookData.author;
      const found = bookData.weeks.find(function (w) { return w.week === activeWeek && w.unlocked; });
      if (!found) activeWeek = (bookData.weeks.find(function (w) { return w.unlocked; }) || bookData.weeks[0]).week;
      renderTabs();
      renderWeek(bookData.weeks.find(function (w) { return w.week === activeWeek; }));
    }
    document.getElementById("fontUp").onclick = function () {
      fontSize = Math.min(26, fontSize + 2);
      document.documentElement.style.setProperty("--font-size", fontSize + "px");
      localStorage.setItem("botm_font_size", String(fontSize));
    };
    document.getElementById("fontDown").onclick = function () {
      fontSize = Math.max(14, fontSize - 2);
      document.documentElement.style.setProperty("--font-size", fontSize + "px");
      localStorage.setItem("botm_font_size", String(fontSize));
    };
    window.addEventListener("scroll", function () {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const pct = max > 0 ? Math.min(100, (window.scrollY / max) * 100) : 0;
      document.getElementById("progressBar").style.width = pct + "%";
    });
    loadBook().catch(function (err) {
      const body = document.getElementById("readerBody");
      body.innerHTML = "";
      const p = document.createElement("p");
      p.style.color = "#a33";
      p.style.textAlign = "center";
      p.textContent = "Could not load Book of the Month: " + err.message;
      body.appendChild(p);
    });
  </script>
</body>
</html>`;
      return new Response(html, {
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }
      });
    }

    if (url.pathname === '/api/botm' && request.method === 'GET') {
      const auth = await requireAuth(request, env);
      if (auth.response) return auth.response;
      const month = url.searchParams.get('month') || '2027-01';
      const weekParam = url.searchParams.get('week');
      const preview = url.searchParams.get('preview') === '1';
      const today = new Date().toISOString().slice(0, 10);

      if (!env.SCHEDULES) {
        return new Response(JSON.stringify({ ok: false, error: "SCHEDULES KV binding missing" }), {
          status: 500,
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      }

      const raw = await env.SCHEDULES.get(`botm:${month}`);
      if (!raw) {
        return new Response(JSON.stringify({ ok: false, error: `No book found for ${month}` }), {
          status: 404,
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      }

      const book = JSON.parse(raw);
      const weeks = book.weeks.map((w) => {
        const unlocked = preview || today >= w.releaseDate;
        return unlocked
          ? { ...w, unlocked: true }
          : { week: w.week, releaseDate: w.releaseDate, wordCount: w.wordCount, unlocked: false };
      });

      if (weekParam) {
        const target = weeks.find((w) => String(w.week) === String(weekParam));
        if (!target) {
          return new Response(JSON.stringify({ ok: false, error: "Week not found" }), {
            status: 404,
            headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
          });
        }
        return new Response(JSON.stringify({
          ok: true,
          month: book.month,
          title: book.title,
          author: book.author,
          week: target
        }), {
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }
        });
      }

      return new Response(JSON.stringify({
        ok: true,
        month: book.month,
        title: book.title,
        author: book.author,
        totalWords: book.totalWords,
        weeks
      }), {
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }
      });
    }

    if (url.pathname === '/api/screensaver-meta' && request.method === 'GET') {
      const weather = await getWeatherSummary(env, request);
      const quote = typeof getDailyQuoteAndArtPrompt === "function"
        ? await getDailyQuoteAndArtPrompt(env, false)
        : null;
      let botm = null;
      if (env.SCHEDULES) {
        const now = new Date();
        const ym = now.getUTCFullYear() + "-" + String(now.getUTCMonth() + 1).padStart(2, "0");
        const today = now.toISOString().slice(0, 10);
        const raw = await env.SCHEDULES.get("botm:" + ym) || await env.SCHEDULES.get("botm:2027-01");
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            const weeks = Array.isArray(parsed.weeks) ? parsed.weeks : [];
            const unlocked = weeks.filter(function (w) { return w.releaseDate && w.releaseDate <= today; });
            const activeWeek = unlocked.length > 0 ? unlocked[unlocked.length - 1].week : 0;
            botm = {
              month: parsed.month || ym,
              title: parsed.title || "",
              author: parsed.author || "",
              totalWeeks: weeks.length || 4,
              unlockedWeeks: unlocked.length,
              activeWeek: activeWeek,
              nextReleaseDate: (weeks.find(function (w) { return w.releaseDate && w.releaseDate > today; }) || {}).releaseDate || null
            };
          } catch (_) {}
        }
      }
      return new Response(JSON.stringify({ weather, quote, botm }), {
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
      });
    }

    if (url.pathname === '/api/daily-art' && request.method === 'GET') {
      const forceRefresh = url.searchParams.get('refresh') === '1' || url.searchParams.has('t');
      let data = (!forceRefresh && env.SCHEDULES) ? await env.SCHEDULES.get('daily:art:v2', { type: 'arrayBuffer' }) : null;
      if (!data) {
        const generated = await generateDailyBitmap(env, forceRefresh);
        if (env.SCHEDULES) {
          await env.SCHEDULES.put('daily:art:v2', generated.buffer, { expirationTtl: 172800 });
        }
        data = generated.buffer;
      }
      return new Response(data, {
        headers: {
          'Content-Type': 'application/octet-stream',
          'Cache-Control': 'public, max-age=3600',
          'Access-Control-Allow-Origin': '*'
        }
      });
    }

    if (url.pathname === '/api/morning-reading' && request.method === 'POST') {
      try {
        const body = await request.json().catch(() => ({}));
        const validCats = Array.isArray(body.categories) && body.categories.length > 0
          ? body.categories
          : ['inspirational', 'religion', 'proverbs', 'philosophy'];
        const quotes = [];

        // 1. Inspirational Quotes (ZenQuotes)
        if (validCats.includes('inspirational')) {
          try {
            const zRes = await fetch('https://zenquotes.io/api/random', {
              headers: { 'User-Agent': 'MorningHeavy/1.0' }
            });
            if (zRes.ok) {
              const zData = await zRes.json();
              const item = Array.isArray(zData) ? zData[0] : null;
              if (item && item.q && item.a && item.a !== 'Unknown') {
                quotes.push({ text: item.q.trim(), cite: item.a.trim() + ' · Quote' });
              }
            }
          } catch {}
        }

        // 2. Religion / Scripture (bible-api.com)
        if (validCats.includes('religion')) {
          try {
            const passages = [
              'lamentations+3:22-24', 'psalm+118:24', 'isaiah+40:31',
              'psalm+90:14', 'matthew+11:28', 'psalm+143:8', 'psalm+23:1-3'
            ];
            const pick = passages[Math.floor(Math.random() * passages.length)];
            const bRes = await fetch('https://bible-api.com/' + pick);
            if (bRes.ok) {
              const bData = await bRes.json();
              if (bData && bData.text && bData.reference) {
                quotes.push({
                  text: bData.text.replace(/\s+/g, ' ').trim(),
                  cite: bData.reference + ' · Scripture'
                });
              }
            }
          } catch {}
        }

        // 3. Proverbs (bible-api.com - Book of Proverbs)
        if (validCats.includes('proverbs')) {
          try {
            const proverbs = [
              'proverbs+3:5-6', 'proverbs+4:23', 'proverbs+16:3',
              'proverbs+17:22', 'proverbs+27:17', 'proverbs+15:1', 'proverbs+16:9'
            ];
            const pick = proverbs[Math.floor(Math.random() * proverbs.length)];
            const pRes = await fetch('https://bible-api.com/' + pick);
            if (pRes.ok) {
              const pData = await pRes.json();
              if (pData && pData.text && pData.reference) {
                quotes.push({
                  text: pData.text.replace(/\s+/g, ' ').trim(),
                  cite: pData.reference + ' · Proverb'
                });
              }
            }
          } catch {}
        }

        // 4. Philosophy (Stoic Quotes API)
        if (validCats.includes('philosophy')) {
          try {
            const sRes = await fetch('https://stoic-quotes.com/api/quote', {
              headers: { 'User-Agent': 'MorningHeavy/1.0' }
            });
            if (sRes.ok) {
              const sData = await sRes.json();
              if (sData && sData.text && sData.author) {
                quotes.push({
                  text: sData.text.trim(),
                  cite: sData.author.trim() + ' · Philosophy'
                });
              }
            }
          } catch {}
        }

        if (quotes.length === 0) throw new Error('External quote sources unavailable');

        return new Response(JSON.stringify({ quotes: quotes.slice(0, 4) }), {
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message, quotes: [] }), {
          status: 502,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
        });
      }
    }

    if (url.pathname === '/api/shuffle-words' && request.method === 'GET') {
      const POOL = [
        "Velvet cushion", "Pine needle", "Lighthouse", "Amber jar", "Morning dew",
        "Saddle stitch", "Willow bark", "Copper kettle", "River pebble", "Cedar box",
        "Folded linen", "Driftwood", "Clay teapot", "Fern leaf", "Mossy stone",
        "Canvas sail", "Warm wool", "Paper crane", "Silver coin", "Acorn cap",
        "Birch twig", "Glass marble", "Linen curtain", "Brass compass", "Oak leaf",
        "Porcelain cup", "Wool blanket", "Chalk cliff", "Sea glass", "Leather strap",
        "Tin whistle", "Balsa glider", "Slate tile", "Spruce cone", "Cotton thread",
        "Pewter spoon", "Bamboo flute", "Flannel shirt", "Granite step", "Maple seed",
        "Wicker basket", "Cork stopper", "Pebble path", "Iron hinge", "Satin ribbon",
        "Clover bloom", "Harbor buoy", "Canvas tent", "Walnut shell", "Copper wire",
        "Feather quill", "Reed mat", "Honeycomb", "Thistle pod", "Sand dollar",
        "Suede glove", "Larch branch", "Pumice stone", "Wooden oar", "Teak tray"
      ];
      // Deterministic daily shuffle using YYYY-MM-DD so every day gets a fresh 20-word set
      const today = new Date().toISOString().slice(0, 10);
      let seed = 0;
      for (let i = 0; i < today.length; i++) seed = (seed * 31 + today.charCodeAt(i)) >>> 0;
      const copy = POOL.slice();
      for (let i = copy.length - 1; i > 0; i--) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        const j = seed % (i + 1);
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return new Response(JSON.stringify({ date: today, words: copy.slice(0, 20) }), {
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
      });
    }

    // API: Luna Sleep Coach Chat Endpoint
    if (url.pathname === '/api/chat' && request.method === 'POST') {
      const auth = await requireAuth(request, env);
      if (auth.response) return auth.response;
      const quota = await checkAndIncrementQuota(auth.user.email, "chat", env);
      if (!quota.ok) return quota.response;
      try {
        if (!env.AI) {
          throw new Error("Workers AI binding 'AI' is missing in settings.");
        }

        const { message } = await request.json();
        const systemPrompt = "You are Luna, an evidence-based circadian and CBT-I sleep coach for Morning Heavy. Respond in exactly 2 to 3 concise, calming, science-grounded sentences. Never suggest staring at screens, logging detailed journals in databases, or tracking metrics. Focus on physiological down-regulation, morning light/cortisol anchors, and somatic calming.";

        const aiResponse = await env.AI.run(MODEL_ID, {
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: message }
          ]
        });

        const reply = extractAiText(aiResponse);

        return new Response(JSON.stringify({ response: reply.trim() }), {
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
        });
      } catch (err) {
        return new Response(JSON.stringify({
          response: "AI Debug Error: " + err.message
        }), { headers: { 'Content-Type': 'application/json' } });
      }
    }

    // API: Rest Efficacy Directive (Closed Feedback Loop)
    if (url.pathname === '/api/feedback-advice' && request.method === 'POST') {
      const auth = await requireAuth(request, env);
      if (auth.response) return auth.response;
      const quota = await checkAndIncrementQuota(auth.user.email, "advice", env);
      if (!quota.ok) return quota.response;
      try {
        if (!env.AI) {
          throw new Error("Workers AI binding 'AI' is missing in settings.");
        }

        const { rating, struggle } = await request.json();
        const systemPrompt = "You are Luna, an evidence-based circadian and CBT-I sleep coach for Morning Heavy. The user completed a sleep check-in with rating " + rating + "/5 and barrier: " + (struggle || 'General rest') + ". Provide exactly 2 to 3 concise, empathetic, science-grounded sentences directing their immediate next behavioral action. Focus purely on somatic nervous system regulation or daytime circadian anchors.";

        const aiResponse = await env.AI.run(MODEL_ID, {
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: "My current state is " + rating + "/5 stars with " + (struggle || 'General check-in') + ". What is my immediate next action?" }
          ]
        });

        const adviceText = extractAiText(aiResponse);

        return new Response(JSON.stringify({ advice: adviceText.trim() }), {
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
        });
      } catch (err) {
        return new Response(JSON.stringify({
          advice: "AI Debug Error: " + err.message
        }), { headers: { 'Content-Type': 'application/json' } });
      }
    }

    // Serve Frontend Application
    return new Response(HTML_CONTENT, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache'
      }
    });
  }
};

const HTML_CONTENT = [
  '<!DOCTYPE html>',
  '<html lang="en">',
  '<head>',
  '  <meta charset="UTF-8">',
  '  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">',
  '  <title>Morning Heavy - Circadian Rest Companion</title>',
  '  <link rel="manifest" href="/manifest.json">',
  '  <meta name="theme-color" content="#090d16">',
  '  <meta name="apple-mobile-web-app-capable" content="yes">',
  '  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">',
  '  <meta name="apple-mobile-web-app-title" content="Morning Heavy">',
  '  <link rel="apple-touch-icon" href="/apple-touch-icon.png">',
  '  <link rel="icon" type="image/png" href="/favicon-32.png">',
  '  <style>',
  '    :root { --bg: #090d16; --card-bg: #111827; --border: #1f293d; --accent: #38bdf8; --morning: #fbbf24; --text: #f1f5f9; --text-muted: #94a3b8; }',
  '    * { box-sizing: border-box; }',
  '    body { margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; background: var(--bg); color: var(--text); display: flex; justify-content: center; min-height: 100vh; overflow-x: hidden; -webkit-font-smoothing: antialiased; }',
  '    .container { width: 100%; max-width: 540px; padding: 16px 14px 60px; display: flex; flex-direction: column; gap: 14px; transition: max-width 0.2s ease; }',
  '    .main-grid { display: flex; flex-direction: column; gap: 14px; }',
  '    .tools-column { display: flex; flex-direction: column; gap: 14px; }',
  '    header { display: flex; flex-direction: column; gap: 10px; padding-bottom: 6px; }',
  '    .header-top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; width: 100%; gap: 8px; }',
  '    .logo-container { display: flex; align-items: center; gap: 8px; font-size: 1.15rem; font-weight: 700; color: #fff; text-decoration: none; white-space: nowrap; }',
  '    .logo-img { height: 30px; width: auto; border-radius: 4px; }',
  '    .badge { font-size: 0.7rem; color: #6ee7b7; background: rgba(16, 185, 129, 0.12); border: 1px solid rgba(16, 185, 129, 0.25); padding: 3px 8px; border-radius: 9999px; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }',
  '    .header-links { display: flex; flex-wrap: wrap; gap: 8px; width: 100%; }',
  '    .nav-link { flex: 1; font-size: 0.76rem; color: #cbd5e1; text-decoration: none; background: #1e293b; border: 1px solid var(--border); padding: 7px 12px; border-radius: 6px; font-weight: 500; text-align: center; white-space: nowrap; cursor: pointer; transition: background 0.15s ease; }',
  '    .nav-link:hover { background: #334155; color: #fff; }',
  '    .card { background: var(--card-bg); border: 1px solid var(--border); border-radius: 12px; padding: 16px; }',
  '    .card-header-row { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; gap: 8px; }',
  '    h2, h3 { margin: 0; font-size: 1rem; font-weight: 600; color: #fff; }',
  '    p { margin: 0 0 10px 0; font-size: 0.82rem; color: var(--text-muted); line-height: 1.4; }',
  '    input, textarea, button, select { font-family: inherit; border-radius: 8px; font-size: 0.88rem; }',
  '    .segmented-control { display: grid; grid-template-columns: 1fr 1fr; background: #0b1120; border: 1px solid var(--border); border-radius: 9px; padding: 3px; margin: 12px 0; }',
  '    .seg-btn { background: transparent; border: none; color: var(--text-muted); padding: 8px 10px; font-size: 0.8rem; font-weight: 600; border-radius: 6px; cursor: pointer; transition: all 0.15s ease; }',
  '    .seg-btn.active-evening { background: #1e293b; color: var(--accent); }',
  '    .seg-btn.active-morning { background: #1e293b; color: var(--morning); }',
  '    .time-bar { display: flex; align-items: center; justify-content: space-between; background: #0b1120; border: 1px solid var(--border); border-radius: 9px; padding: 8px 12px; margin-bottom: 8px; gap: 10px; }',
  '    .time-bar-label { font-size: 0.76rem; font-weight: 600; color: #cbd5e1; }',
  '    .time-bar-sub { font-size: 0.7rem; color: var(--text-muted); display: block; margin-top: 1px; }',
  '    input[type="time"] { background: #1e293b; border: 1px solid #334155; color: #fff; padding: 6px 10px; font-size: 0.92rem; font-weight: 600; border-radius: 6px; -webkit-appearance: none; appearance: none; }',
  '    .sleep-status-bar { display: flex; align-items: center; justify-content: space-between; font-size: 0.74rem; padding: 7px 10px; border-radius: 8px; margin-bottom: 8px; gap: 8px; }',
  '    .sleep-status-ok { background: rgba(16, 185, 129, 0.08); border: 1px solid rgba(16, 185, 129, 0.22); color: #a7f3d0; }',
  '    .sleep-status-warn { background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.35); color: #fde68a; flex-direction: column; align-items: flex-start; }',
  '    .warn-action-row { display: flex; gap: 6px; margin-top: 6px; flex-wrap: wrap; }',
  '    .mini-fix-btn { background: rgba(245, 158, 11, 0.2); border: 1px solid rgba(245, 158, 11, 0.45); color: #fef3c7; padding: 4px 9px; border-radius: 6px; font-size: 0.72rem; font-weight: 600; cursor: pointer; }',
  '    .mini-fix-btn:hover { background: rgba(245, 158, 11, 0.32); }',
  '    .cycle-suggestions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 8px; font-size: 0.72rem; color: var(--text-muted); }',
  '    .cycle-chip { background: #0b1120; border: 1px solid var(--border); color: #cbd5e1; padding: 4px 8px; border-radius: 6px; font-size: 0.71rem; cursor: pointer; }',
  '    .cycle-chip:hover { border-color: var(--morning); color: var(--morning); }',
  '    .customize-row { display: flex; justify-content: stretch; margin: 10px 0 8px; }',
  '    .customize-link { width: 100%; justify-content: space-between; background: rgba(56, 189, 248, 0.08); border: 1px solid rgba(56, 189, 248, 0.3); color: #e0f2fe; font-size: 0.78rem; font-weight: 600; cursor: pointer; padding: 8px 12px; border-radius: 8px; display: inline-flex; align-items: center; gap: 6px; transition: all 0.15s ease; }',
  '    .customize-link:hover { background: rgba(56, 189, 248, 0.15); border-color: var(--accent); color: #fff; }',
  '    .filter-drawer { display: none; flex-direction: column; gap: 10px; padding: 10px 12px; background: #0b1120; border: 1px solid var(--border); border-radius: 8px; margin-bottom: 12px; }',
  '    .filter-drawer.open { display: flex; }',
  '    .drawer-section-label { font-size: 0.69rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--text-muted); font-weight: 700; margin-bottom: 5px; display: block; }',
  '    .filter-pills-row { display: flex; flex-wrap: wrap; gap: 6px; }',
  '    .reading-pref-block { border-top: 1px solid rgba(255,255,255,0.07); padding-top: 9px; }',
  '    .toggle-pill { background: rgba(56, 189, 248, 0.12); border: 1px solid rgba(56, 189, 248, 0.35); color: #e0f2fe; padding: 5px 10px; border-radius: 9999px; font-size: 0.72rem; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; }',
  '    .toggle-pill.off { background: #111827; border-color: var(--border); color: #64748b; font-weight: 500; }',
  '    .read-pill { background: rgba(251, 191, 36, 0.12); border: 1px solid rgba(251, 191, 36, 0.4); color: #fef3c7; padding: 5px 10px; border-radius: 9999px; font-size: 0.72rem; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; }',
  '    .read-pill.off { background: #111827; border-color: var(--border); color: #64748b; font-weight: 500; }',
  '    textarea { width: 100%; background: #0b1120; border: 1px solid var(--border); color: #fff; padding: 10px; }',
  '    button.btn-primary { width: 100%; background: #2563eb; color: #fff; border: none; padding: 11px; font-weight: 600; cursor: pointer; }',
  '    button.btn-primary:active { background: #1d4ed8; }',
  '    .timeline-item { display: flex; align-items: center; justify-content: space-between; padding: 10px 0; border-bottom: 1px solid rgba(255, 255, 255, 0.05); gap: 12px; }',
  '    .timeline-item:last-child { border-bottom: none; }',
  '    .timeline-label-group { display: flex; flex-direction: column; min-width: 0; }',
  '    .timeline-title { font-size: 0.86rem; color: #f1f5f9; font-weight: 500; line-height: 1.25; }',
  '    .timeline-sub { font-size: 0.74rem; color: var(--text-muted); margin-top: 2px; line-height: 1.3; }',
  '    .timeline-time { font-size: 0.92rem; font-weight: 700; white-space: nowrap; text-align: right; }',
  '    .time-evening { color: var(--accent); }',
  '    .time-morning { color: var(--morning); }',
  '    .star-row { display: flex; gap: 10px; font-size: 2rem; cursor: pointer; margin-bottom: 12px; user-select: none; }',
  '    .star-btn { color: #334155; }',
  '    .star-btn.active { color: #fbbf24; }',
  '    .chip-btn { background: #1e293b; border: 1px solid #334155; color: var(--text-muted); padding: 7px 11px; border-radius: 16px; font-size: 0.76rem; cursor: pointer; }',
  '    .chip-btn.selected { background: #2563eb; color: #fff; border-color: #3b82f6; }',
  '    .action-btn { flex: 1; padding: 10px 10px; background: #0f172a; border: 1px solid #334155; color: #cbd5e1; border-radius: 6px; font-size: 0.78rem; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px; white-space: nowrap; text-decoration: none; }',
  '    .action-btn:hover { border-color: #64748b; color: #fff; }',
  '    .action-btn:disabled { opacity: 0.65; cursor: wait; }',
  '    .calc-actions { display: flex; gap: 8px; margin-top: 12px; border-top: 1px solid rgba(255,255,255,0.06); padding-top: 12px; }',
  '    .e1001-sync-row { display: flex; align-items: center; gap: 8px; margin-top: 8px; }',
  '    .e1001-code-input { width: 112px; background: #0b1120; border: 1px solid #334155; color: #fff; padding: 9px 10px; font-size: 0.9rem; font-weight: 700; letter-spacing: 0.14em; text-align: center; border-radius: 6px; }',
  '    .e1001-status { display: none; margin-top: 6px; font-size: 0.74rem; color: #6ee7b7; }',
  '    .e1001-status.error { color: #fca5a5; }',
  '    .android-hint-box { display: none; margin-top: 10px; padding: 10px 12px; background: #0b1120; border: 1px solid #334155; border-radius: 8px; font-size: 0.76rem; color: #cbd5e1; line-height: 1.4; }',
  '    .shuffle-box { min-height: 64px; display: flex; align-items: center; justify-content: center; font-size: 1.35rem; font-weight: 600; color: #38bdf8; text-align: center; padding: 6px; }',
  '    .print-only { display: none; }',
  '    footer { display: flex; flex-direction: column; align-items: center; gap: 6px; padding-top: 10px; border-top: 1px solid var(--border); font-size: 0.74rem; color: var(--text-muted); text-align: center; line-height: 1.4; }',
  '    footer a, footer button.link-btn { color: var(--accent); text-decoration: none; background: none; border: none; padding: 0; font-size: 0.74rem; cursor: pointer; }',
  '    /* Desktop Responsive Two-Column Dashboard */',
  '    @media (min-width: 860px) {',
  '      .container { max-width: 980px; padding: 28px 24px 64px; gap: 20px; }',
  '      header { flex-direction: row; align-items: center; justify-content: space-between; border-bottom: 1px solid var(--border); padding-bottom: 14px; }',
  '      .header-top { width: auto; justify-content: flex-start; gap: 14px; }',
  '      .header-links { width: auto; }',
  '      .nav-link { flex: initial; padding: 7px 14px; }',
  '      .main-grid { display: grid; grid-template-columns: 1.15fr 1fr; gap: 20px; align-items: start; }',
  '      #calculator-card { position: sticky; top: 24px; padding: 20px; }',
  '      .tools-column { gap: 16px; }',
  '      .card { padding: 18px; }',
  '      footer { flex-direction: row; justify-content: space-between; text-align: left; padding-top: 14px; }',
  '    }',
  '    /* Detailed In-App User Guide Modal */',
  '    .modal-backdrop { display: none; position: fixed; inset: 0; background: rgba(3, 7, 18, 0.84); backdrop-filter: blur(4px); z-index: 1000; align-items: flex-end; justify-content: center; padding: 12px; }',
  '    .modal-backdrop.open { display: flex; }',
  '    @media (min-width: 560px) { .modal-backdrop { align-items: center; } }',
  '    .modal-sheet { width: 100%; max-width: 530px; max-height: 88vh; overflow-y: auto; background: #111827; border: 1px solid #334155; border-radius: 14px; padding: 18px; box-shadow: 0 20px 40px rgba(0,0,0,0.65); }',
  '    .modal-header { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid var(--border); padding-bottom: 10px; margin-bottom: 12px; position: sticky; top: 0; background: #111827; z-index: 2; }',
  '    .modal-close { background: #1e293b; border: 1px solid #334155; color: #cbd5e1; width: 30px; height: 30px; border-radius: 6px; font-size: 1.1rem; line-height: 1; cursor: pointer; display: flex; align-items: center; justify-content: center; }',
  '    .modal-close:hover { color: #fff; background: #334155; }',
  '    .guide-callout { background: rgba(16, 185, 129, 0.08); border: 1px solid rgba(16, 185, 129, 0.25); border-radius: 8px; padding: 10px 12px; margin-bottom: 14px; font-size: 0.79rem; color: #d1fae5; line-height: 1.45; }',
  '    .guide-rhythm-box { background: #0b1120; border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; margin-bottom: 14px; }',
  '    .guide-rhythm-title { font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--accent); font-weight: 700; margin-bottom: 6px; }',
  '    .guide-rhythm-grid { display: grid; grid-template-columns: 1fr; gap: 6px; font-size: 0.77rem; color: #cbd5e1; line-height: 1.35; }',
  '    .guide-step { padding: 11px 0; border-bottom: 1px solid rgba(255,255,255,0.06); }',
  '    .guide-step:last-of-type { border-bottom: none; }',
  '    .guide-step-title { font-size: 0.88rem; font-weight: 600; color: #fff; margin-bottom: 5px; display: flex; align-items: center; gap: 7px; }',
  '    .guide-step-num { background: #1e293b; color: var(--accent); border: 1px solid #334155; font-size: 0.7rem; font-weight: 700; width: 20px; height: 20px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }',
  '    .guide-step p { margin: 0 0 6px 0; font-size: 0.79rem; color: var(--text-muted); line-height: 1.45; }',
  '    .guide-bullets { margin: 4px 0 0 0; padding-left: 16px; color: #cbd5e1; font-size: 0.77rem; line-height: 1.45; }',
  '    .guide-bullets li { margin-bottom: 5px; }',
  '    .guide-footer-actions { display: flex; gap: 8px; margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--border); }',
  '    /* Single-Page Bedside Card Print Stylesheet */',
  '    @page { size: auto; margin: 0.32in; }',
  '    @media print {',
  '      body { background: #ffffff !important; color: #000000 !important; display: block; margin: 0; padding: 0; }',
  '      .container { max-width: 100%; padding: 0; display: block; }',
  '      .main-grid { display: block; }',
  '      header, .no-print, .tools-column, footer, .modal-backdrop, .card-header-row, .calc-intro, .segmented-control, .time-bar, .sleep-status-bar, .cycle-suggestions, .customize-row, .filter-drawer, #active-tab-results, .calc-actions, .e1001-sync-row, .e1001-status, .android-hint-box { display: none !important; }',
  '      #calculator-card { position: static !important; background: #ffffff !important; border: 1.5px solid #000000 !important; color: #000000 !important; padding: 10px 14px !important; border-radius: 6px; page-break-inside: avoid; break-inside: avoid; }',
  '      .print-only { display: block !important; }',
  '      .print-header { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1.5px solid #000; padding-bottom: 3px; margin-bottom: 5px; }',
  '      .print-header h1 { margin: 0; font-size: 1rem; color: #000; }',
  '      .print-header p { margin: 0; font-size: 0.72rem; font-weight: 600; color: #222; }',
  '      .print-section-title { font-size: 0.68rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; border-bottom: 1px solid #000; padding-bottom: 2px; margin: 6px 0 2px 0; color: #000; }',
  '      .timeline-item { border-bottom: 1px solid #dddddd !important; padding: 2.5px 0 !important; }',
  '      .timeline-title { color: #000000 !important; font-size: 0.76rem !important; font-weight: 600; line-height: 1.12; }',
  '      .timeline-sub { color: #333333 !important; font-size: 0.66rem !important; margin-top: 1px; line-height: 1.12; }',
  '      .timeline-time { color: #000000 !important; font-size: 0.8rem !important; font-weight: 700; }',
  '      .print-reading-box { margin-top: 7px; padding: 6px 9px; border: 1px solid #333; background: #f9f9f9; border-radius: 5px; }',
  '      .print-reading-title { font-size: 0.68rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: #000; margin-bottom: 4px; border-bottom: 1px solid #ccc; padding-bottom: 2px; }',
  '      .print-reading-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; font-size: 0.65rem; line-height: 1.25; color: #111; }',
  '      .print-quote-item { margin-bottom: 4px; }',
  '      .print-quote-item:last-child { margin-bottom: 0; }',
  '      .print-quote-text { font-style: italic; color: #000; }',
  '      .print-quote-cite { font-weight: 700; color: #222; font-size: 0.61rem; display: block; margin-top: 1px; }',
  '      .print-note { margin-top: 5px; padding: 4px 8px; border: 1px dashed #666; background: #ffffff; font-size: 0.66rem; line-height: 1.22; color: #000; border-radius: 4px; }',
  '    }',
  '  </style>',
  '</head>',
  '<body>',
  '  <div class="container">',
  '    <header>',
  '      <div class="header-top">',
  '        <a href="https://sleep.morningheavy.com" class="logo-container" title="Morning Heavy App Home">',
  '          <img src="/logo.png" alt="Morning Heavy" class="logo-img">',
  '          <span>Morning Heavy</span>',
  '        </a>',
  '        <div class="badge"><span>●</span> Privacy-First Sync</div>',
  '        <button id="authBtn" type="button" style="margin-left:8px;padding:6px 12px;border-radius:999px;border:1px solid rgba(148,163,184,0.35);background:rgba(15,23,42,0.55);color:#f8fafc;font-size:12px;font-weight:600;cursor:pointer;">Sign In</button>',
  '      </div>',
  '      <div class="header-links">',
  '        <button type="button" id="open-guide-btn" class="nav-link">How It Works</button>',
  '        <a href="/reader" class="nav-link">Book Club</a>',
  '        <a href="https://morningheavy.com" target="_blank" rel="noopener noreferrer" class="nav-link">Visit Morning Heavy ↗</a>',
  '        <button type="button" id="pwa-install-btn" class="nav-link" style="display:inline-flex;background:rgba(56,189,248,0.14);border:1px solid rgba(56,189,248,0.4);color:#7dd3fc;cursor:pointer;">Install App</button>',
  '      </div>',
  '    </header>',
  '    <main class="main-grid">',
  '      <section class="card" id="calculator-card">',
  '        <div class="card-header-row">',
  '          <h3>Circadian Rhythm Calculator</h3>',
  '          <a href="https://morningheavy.com/blogs/morning-routine/how-to-reverse-engineer-your-best-sleep-inside-the-circadian-rhythm-calculator" target="_blank" rel="noopener noreferrer" style="font-size: 0.74rem; color: var(--accent); text-decoration: none; white-space: nowrap;">Why These Times? ↗</a>',
  '        </div>',
  '        <p class="calc-intro">Map your biological anchors—then sync to your calendar or print for your nightstand.</p>',
  '        <div class="segmented-control">',
  '          <button type="button" id="tab-evening" class="seg-btn active-evening">&#9790; Evening Wind-Down</button>',
  '          <button type="button" id="tab-morning" class="seg-btn">&#9728; Morning Anchors</button>',
  '        </div>',
  '        <div class="time-bar" id="evening-input-bar">',
  '          <div>',
  '            <span class="time-bar-label">Target Bedtime</span>',
  '            <span class="time-bar-sub" id="rec-bedtime-hint">Cutoffs count backward from lights out</span>',
  '          </div>',
  '          <input type="time" id="bedtime-input" value="22:30">',
  '        </div>',
  '        <div class="time-bar" id="morning-input-bar" style="display: none;">',
  '          <div>',
  '            <span class="time-bar-label">Target Wake Time</span>',
  '            <span class="time-bar-sub">Choose a 90m sleep cycle or set custom time</span>',
  '          </div>',
  '          <input type="time" id="waketime-input" value="06:15">',
  '        </div>',
  '        <div class="cycle-suggestions" id="cycle-suggestions-row" style="display: none;">',
  '          <span>Recommended:</span>',
  '          <button type="button" class="cycle-chip" id="cycle-5-btn"></button>',
  '          <button type="button" class="cycle-chip" id="cycle-6-btn"></button>',
  '        </div>',
  '        <div id="sleep-duration-banner" class="sleep-status-bar sleep-status-ok"></div>',
  '        <div class="customize-row">',
  '          <button type="button" id="customize-toggle" class="customize-link"><span>&#9881; Customize habits &amp; printout</span> <span id="customize-arrow">&#9662;</span></button>',
  '        </div>',
  '        <div class="filter-drawer" id="filter-drawer">',
  '          <div>',
  '            <span class="drawer-section-label">Active Habit Cutoffs</span>',
  '            <div class="filter-pills-row">',
  '              <button type="button" id="toggle-caffeine" class="toggle-pill"><span id="icon-caffeine">&#10003;</span> Caffeine</button>',
  '              <button type="button" id="toggle-alcohol" class="toggle-pill"><span id="icon-alcohol">&#10003;</span> Alcohol</button>',
  '              <button type="button" id="toggle-workout" class="toggle-pill off"><span id="icon-workout">&#10005;</span> Late Workout</button>',
  '              <button type="button" id="toggle-nicotine" class="toggle-pill off"><span id="icon-nicotine">&#10005;</span> Nicotine</button>',
  '            </div>',
  '          </div>',
  '          <div class="reading-pref-block">',
  '            <span class="drawer-section-label">Bedside Card Morning Reading (Select Multiple or None)</span>',
  '            <div class="filter-pills-row">',
  '              <button type="button" class="read-pill" data-cat="inspirational"><span class="read-icon">&#10003;</span> Inspirational Quotes</button>',
  '              <button type="button" class="read-pill off" data-cat="religion"><span class="read-icon">&#10005;</span> Religion</button>',
  '              <button type="button" class="read-pill off" data-cat="proverbs"><span class="read-icon">&#10005;</span> Proverbs</button>',
  '              <button type="button" class="read-pill off" data-cat="philosophy"><span class="read-icon">&#10005;</span> Philosophy</button>',
  '              <button type="button" id="read-none-btn" class="read-pill off"><span class="read-icon">&#10005;</span> None</button>',
  '            </div>',
  '          </div>',
  '        </div>',
  '        <div id="active-tab-results"></div>',
  '        <div class="print-only" id="print-full-sheet">',
  '          <div class="print-header">',
  '            <h1>Morning Heavy — Circadian Anchor Card</h1>',
  '            <p id="print-summary-line"></p>',
  '          </div>',
  '          <div class="print-section-title">Evening Wind-Down Protocol</div>',
  '          <div id="print-evening-list"></div>',
  '          <div class="print-section-title">Morning Anchor Protocol</div>',
  '          <div id="print-morning-list"></div>',
  '          <div class="print-reading-box" id="print-reading-container">',
  '            <div class="print-reading-title" id="print-reading-title">Morning Quiet-Hours Reading (Screen-Free First 45 Mins &mdash; Skip Breaking News)</div>',
  '            <div class="print-reading-grid" id="print-reading-grid"></div>',
  '          </div>',
  '          <div class="print-note"><strong>Woke up earlier or later than planned?</strong> Follow the <strong>+minute offsets</strong> from the moment you open your eyes, while keeping tonight&rsquo;s evening bedtime cutoffs fixed.</div>',
  '        </div>',
  '        <div class="calc-actions">',
  '          <a id="add-to-calendar-btn" href="/api/calendar.ics" class="action-btn">',
  '            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
  '            Sync Full Day (.ics)',
  '          </a>',
  '          <button type="button" id="print-routine-btn" class="action-btn">',
  '            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>',
  '            <span id="print-btn-label">Print Bedside Card</span>',
  '          </button>',
  '        </div>',
  '        <div class="e1001-sync-row">',
  '          <input type="text" id="e1001-code-input" class="e1001-code-input" maxlength="6" inputmode="numeric" placeholder="123456" value="" aria-label="6-digit E1001 pairing code">',
  '          <button type="button" id="sync-e1001-btn" class="action-btn" style="border-color: rgba(56,189,248,0.45); color: #e0f2fe;">',
  '            <span id="sync-e1001-label">Sync E1001</span>',
  '          </button>',
  '        </div>',
  '        <div id="e1001-sync-status" class="e1001-status"></div>',
  '        <div id="android-cal-hint" class="android-hint-box">',
  '          <strong>Android Chrome Tip:</strong> Tap <strong>Open</strong> on the downloaded <code>morning-heavy-24h-rhythm.ics</code> notification to import into Samsung/Device Calendar, or import via <a href="https://calendar.google.com/calendar/u/0/r/settings/export" target="_blank" rel="noopener noreferrer" style="color: var(--accent);">Google Calendar Import ↗</a>.',
  '        </div>',
  '      </section>',
  '      <div class="tools-column">',
  '        <section class="card no-print" id="night-shift-section">',
  '          <div class="card-header-row">',
  '            <h3>Night Shift: Circadian Adventure</h3>',
  '            <span style="font-size: 0.7rem; color: #38bdf8;">AI Game</span>',
  '          </div>',
  '          <p style="font-size: 0.82rem; color: var(--muted, #94a3b8); margin: 0 0 10px;">Type whatever messy thing you did today and watch your Adenosine, Cortisol, Melatonin, and Core Temp react hour by hour.</p>',
  '          <textarea id="ns-input" rows="2" placeholder="e.g., Skipped lunch, iced matcha at 3 PM, hot shower at 10 PM..." style="width:100%;box-sizing:border-box;padding:10px;border-radius:8px;border:1px solid var(--border, rgba(148,163,184,0.25));background:rgba(15,23,42,0.75);color:#f8fafc;font-size:0.85rem;margin-bottom:10px;resize:vertical;"></textarea>',
  '          <button type="button" id="ns-run-btn" class="btn-primary" style="width:100%;">Simulate Night</button>',
  '          <div id="ns-status" style="display:none;margin-top:10px;font-size:0.8rem;color:#94a3b8;">Running biology simulation...</div>',
  '          <div id="ns-result" style="display:none;margin-top:14px;padding:14px;background:rgba(15,23,42,0.75);border:1px solid var(--border, rgba(148,163,184,0.25));border-radius:10px;">',
  '            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">',
  '              <div id="ns-headline" style="font-weight:700;font-size:0.95rem;color:#f8fafc;"></div>',
  '              <span id="ns-score" style="font-size:0.78rem;font-weight:700;padding:3px 9px;border-radius:999px;background:rgba(56,189,248,0.18);color:#7dd3fc;"></span>',
  '            </div>',
  '            <div id="ns-forecast" style="font-size:0.84rem;line-height:1.45;color:#e2e8f0;margin-bottom:12px;"></div>',
  '            <div id="ns-timeline" style="display:flex;flex-direction:column;gap:8px;margin-bottom:12px;"></div>',
  '            <div style="border-top:1px solid rgba(255,255,255,0.08);padding-top:10px;">',
  '              <div style="font-size:0.72rem;text-transform:uppercase;letter-spacing:0.05em;color:#fbbf24;font-weight:700;margin-bottom:4px;">One Habit Tweak</div>',
  '              <div id="ns-tweak" style="font-size:0.82rem;color:#cbd5e1;margin-bottom:8px;"></div>',
  '              <button type="button" id="ns-replay-btn" style="padding:7px 12px;border-radius:8px;background:rgba(251,191,36,0.16);border:1px solid rgba(251,191,36,0.4);color:#fde68a;font-size:0.78rem;font-weight:600;cursor:pointer;">Try the Tweak &amp; Replay &rarr;</button>',
  '            </div>',
  '          </div>',
  '        </section>',
  '        <section class="card no-print">',
  '          <h3>Cognitive Shuffle (SDI)</h3>',
  '          <p>Disrupt analytical thought loops with neutral, micro-visual sensory images.</p>',
  '          <div class="shuffle-box" id="shuffle-display">Press Start</div>',
  '          <div style="display: flex; gap: 8px;">',
  '            <button type="button" id="shuffle-toggle-btn" class="btn-primary" style="flex: 2;">Start Shuffle</button>',
  '            <button type="button" id="shuffle-next-btn" class="action-btn" style="flex: 1;">Next</button>',
  '          </div>',
  '        </section>',
  '        <section class="card no-print">',
  '          <div class="card-header-row">',
  '            <h3>Ephemeral Mind Purge</h3>',
  '            <span style="font-size: 0.7rem; color: #6ee7b7;">Client-Only</span>',
  '          </div>',
  '          <p>Dump cognitive weight. Dissolve thoughts from screen memory, or offload them before dissolving.</p>',
  '          <textarea id="purge-input" rows="4" placeholder="Jot down active concerns, racing thoughts, or to-dos for tomorrow..."></textarea>',
  '          <div style="display: flex; flex-direction: column; gap: 8px; margin-top: 10px;">',
  '            <button type="button" id="dissolve-btn" class="btn-primary" style="background: #dc2626;">Release & Dissolve</button>',
  '            <div style="display: flex; gap: 8px;">',
  '              <button type="button" id="download-purge-btn" class="action-btn">Download</button>',
  '              <button type="button" id="email-purge-btn" class="action-btn">Email Me</button>',
  '            </div>',
  '          </div>',
  '        </section>',
  '        <section class="card no-print" id="feedback-section">',
  '          <div class="card-header-row">',
  '            <h3>Rest Efficacy Check-in</h3>',
  '            <span style="font-size: 0.7rem; color: #6ee7b7;">Ephemeral</span>',
  '          </div>',
  '          <p>How settled does your mind and body feel right now?</p>',
  '          <div class="star-row" id="star-row">',
  '            <span class="star-btn" data-value="1">&#9733;</span>',
  '            <span class="star-btn" data-value="2">&#9733;</span>',
  '            <span class="star-btn" data-value="3">&#9733;</span>',
  '            <span class="star-btn" data-value="4">&#9733;</span>',
  '            <span class="star-btn" data-value="5">&#9733;</span>',
  '          </div>',
  '          <div id="struggle-chips" style="display: none; margin-bottom: 12px;">',
  '            <p style="font-size: 0.78rem; color: #cbd5e1; margin-bottom: 8px;">Primary obstacle right now:</p>',
  '            <div style="display: flex; flex-wrap: wrap; gap: 6px;">',
  '              <button type="button" class="chip-btn" data-reason="Racing thoughts / Work replay">Racing Thoughts</button>',
  '              <button type="button" class="chip-btn" data-reason="Physical restlessness / Muscle tension">Physical Tension</button>',
  '              <button type="button" class="chip-btn" data-reason="Woke up mid-night (2-3 AM)">Woke Up Mid-Night</button>',
  '              <button type="button" class="chip-btn" data-reason="Calm, ready for deep sleep">Calm & Drift-Ready</button>',
  '            </div>',
  '          </div>',
  '          <button type="button" id="get-advice-btn" class="btn-primary" style="display: none;">Formulate Action Protocol</button>',
  '          <div id="advice-output-box" style="display: none; margin-top: 14px; padding: 14px; background: rgba(15, 23, 42, 0.75); border: 1px solid var(--border); border-radius: 8px;">',
  '            <div style="font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--accent); font-weight: 700; margin-bottom: 6px;">Luna Action Directive:</div>',
  '            <div id="advice-text" style="font-size: 0.88rem; line-height: 1.45; color: #f8fafc; margin-bottom: 12px;"></div>',
  '            <div style="display: flex; gap: 8px; border-top: 1px solid rgba(255,255,255,0.06); padding-top: 10px;">',
  '              <button type="button" id="download-advice-btn" class="action-btn">Download</button>',
  '              <button type="button" id="email-advice-btn" class="action-btn">Email</button>',
  '            </div>',
  '          </div>',
  '        </section>',
  '        <section class="card no-print">',
  '          <h3>Luna: On-Edge Sleep Coach</h3>',
  '          <p>Ask real-time circadian questions. Ephemeral chat context.</p>',
  '          <div id="luna-output" style="display: none; padding: 12px; background: #0b1120; border-radius: 8px; font-size: 0.86rem; line-height: 1.45; color: #e2e8f0; margin-bottom: 10px;"></div>',
  '          <div style="display: flex; gap: 8px;">',
  '            <input type="text" id="luna-query" placeholder="e.g., Espresso at 4 PM, how to adapt?" style="flex: 1; background: #0b1120; border: 1px solid var(--border); color: #fff; padding: 10px;">',
  '            <button type="button" id="luna-ask-btn" class="btn-primary" style="width: auto; padding: 0 16px;">Ask</button>',
  '          </div>',
  '        </section>',
  '      </div>',
  '    </main>',
  '    <footer>',
  '      <span>100% Client-Side & Ephemeral &bull; Zero tracking cookies or persistence</span>',
  '      <span><button type="button" id="footer-guide-btn" class="link-btn">Open User Guide</button> &bull; <a href="https://morningheavy.com/blogs/news/why-we-built-the-anti-tracking-sleep-app-inside-the-morning-heavy-companion-by-robert-the-morning-heavy-team" target="_blank" rel="noopener noreferrer">Our Philosophy ↗</a></span>',
  '    </footer>',
  '  </div>',
  '  <!-- Detailed In-App User Guide Modal -->',
  '  <div class="modal-backdrop" id="guide-modal" role="dialog" aria-modal="true" aria-labelledby="guide-modal-title">',
  '    <div class="modal-sheet">',
  '      <div class="modal-header">',
  '        <h3 id="guide-modal-title">Morning Heavy — Complete User Guide</h3>',
  '        <button type="button" class="modal-close" id="close-guide-btn" aria-label="Close guide">&times;</button>',
  '      </div>',
  '        <div style="margin-bottom:18px;padding:14px 16px;border-radius:10px;background:rgba(14,165,233,0.08);border:1px solid rgba(56,189,248,0.28);">',
  '          <h4 style="margin:0 0 8px;font-size:15px;color:#38bdf8;">Account &amp; Sign-In (Local Mode vs. Free Account)</h4>',
  '          <p style="margin:0 0 8px;font-size:13px;line-height:1.5;">You can use Morning Heavy right away in <strong>local-only mode</strong> with no account required. Features that rely on AI or cloud sync require a free passwordless email sign-in.</p>',
  '          <ul style="margin:0 0 8px;padding-left:18px;font-size:13px;line-height:1.55;">',
  '            <li><strong>Always Free (No Sign-In):</strong> Circadian Rhythm Calculator, Cognitive Shuffle (SDI), Ephemeral Mind Purge, Bedside Card printout, and Calendar (.ics) export.</li>',
  '            <li><strong>Magic-Link Sign-In:</strong> Click <em>Sign In</em>, enter your email, and click the one-time link sent to your inbox. No passwords are stored.</li>',
  '            <li><strong>Clear Indicators:</strong> When signed out, a dismissible top banner, <em>Sign in</em> pills, and updated button labels show which tools require an account before you click.</li>',
  '            <li><strong>E1001 Hardware Sync:</strong> Physical E1001 devices continue pulling schedules automatically. Pulling or syncing schedules from the web browser requires signing in.</li>',
  '            <li><strong>Luna AI Coach &amp; Rest Efficacy Check-in:</strong> Asking Luna questions or generating a personalized AI Action Protocol (plus its Download/Email buttons) requires being signed in.</li>',
  '            <li><strong>Book of the Month Club (/reader):</strong> The reading room is members-only and prompts signed-out visitors to return home and sign in.</li>',
  '          </ul>',
  '        </div>',
  '      <div class="guide-callout">',
  '        <strong>Anti-Tracking &amp; Screen-Free by Design:</strong> Morning Heavy never tracks sleep scores or sells your data. To power device syncing and monthly reading, we store only your schedule settings, habit toggles, pairing code, and Book of the Month queue in Cloudflare KV. Mind Purge notes stay ephemeral in your browser.',
  '      </div>',
  '      <div class="guide-rhythm-box">',
  '        <div class="guide-rhythm-title">How to Use Morning Heavy Across Your Day</div>',
  '        <div class="guide-rhythm-grid">',
  '          <div><strong>1. Afternoon Setup:</strong> Set tonight&rsquo;s bedtime and tomorrow&rsquo;s wake target, then sync to your E1001, export to your calendar, or print your bedside card.</div>',
  '          <div><strong>2. Pre-Bed Wind-Down:</strong> Offload racing thoughts in the Mind Purge, dim ambient lights, and put your phone away 90 minutes before sleep.</div>',
  '          <div><strong>3. Screen-Free Morning:</strong> Leave your phone untouched for 45 minutes after waking; use your E1001 Book Club reader, bedside card, or passive lock-screen nudges.</div>',
  '        </div>',
  '      </div>',

  '      <div class="guide-rhythm-title" style="margin-top: 18px; border-bottom: 1px solid rgba(255,255,255,0.12); padding-bottom: 6px;">PART 1 — WEB APP USER GUIDE</div>',

  '      <div class="guide-step">',
  '        <div class="guide-step-title"><span class="guide-step-num">W1</span> 24-Hour Circadian Rhythm Calculator</div>',
  '        <p>Switch between <strong>Evening Wind-Down</strong> and <strong>Morning Anchors</strong> to map both halves of your biological clock:</p>',
  '        <ul class="guide-bullets">',
  '          <li><strong>Coupled Sleep Windows:</strong> Changing your <em>Target Bedtime</em> calculates two 90-minute cycle wake options (<strong>5 cycles / 7.5h</strong> and <strong>6 cycles / 9h</strong>, plus a 15-minute fall-asleep buffer).</li>',
  '          <li><strong>Habits &amp; Reading:</strong> Tap <em>Customize habits &amp; printout</em> to toggle <strong>Caffeine</strong>, <strong>Alcohol</strong>, <strong>Late Workout</strong>, and <strong>Nicotine</strong>, plus morning reading categories.</li>',
  '          <li><strong>Bedside Card &amp; Calendar Sync:</strong> Print a single-page analog nightstand card or tap <strong>Sync Full Day (.ics)</strong> for passive 10-minute calendar alerts.</li>',
  '        </ul>',
  '      </div>',
  '      <div class="guide-step">',
  '        <div class="guide-step-title"><span class="guide-step-num">W2</span> Cognitive Shuffle, Mind Purge &amp; Luna AI</div>',
  '        <ul class="guide-bullets">',
  '          <li><strong>Cognitive Shuffle:</strong> Tap <strong>Start Shuffle</strong> and visualize each neutral object for 5 seconds to interrupt racing thought loops.</li>',
  '          <li><strong>Ephemeral Mind Purge:</strong> Dump worries before bed, optionally download (.txt) or email them, then hit <strong>Release &amp; Dissolve</strong> to clear browser memory.</li>',
  '          <li><strong>Rest Efficacy &amp; Luna AI:</strong> Rate your rest (1&ndash;5 stars) or ask <strong>Luna</strong> a timing question for an immediate somatic protocol.</li>',
  '          <li><strong>Night Shift: Circadian Adventure:</strong> Type whatever real-world habits you had today (late meals, afternoon caffeine, screens, stress) and tap <strong>Simulate Night</strong> to see how your Adenosine, Cortisol, Melatonin, and Core Temp react hour by hour. Use <strong>Try the Tweak &amp; Replay</strong> to test one realistic change and compare the Morning Forecast.</li>',
  '        </ul>',
  '      </div>',
  '      <div class="guide-step">',
  '        <div class="guide-step-title"><span class="guide-step-num">W3</span> Pairing &amp; Syncing Your E1001</div>',
  '        <p>Enter your device&rsquo;s <strong>6-digit pairing code</strong> (shown in the E1001 footer) and tap <strong>Sync E1001</strong>. If you haven&rsquo;t changed anything on the web, it pulls your latest on-device bedtime and wake time; if you made changes, it pushes them to your E1001 for its next check-in or Force Sync.</p>',
  '      </div>',

  '      <div class="guide-rhythm-title" style="margin-top: 22px; border-bottom: 1px solid rgba(255,255,255,0.12); padding-bottom: 6px;">PART 2 — reTerminal E1001 DEVICE USER GUIDE (v2.1.36)</div>',

  '      <div class="guide-step">',
  '        <div class="guide-step-title"><span class="guide-step-num">D1</span> First-Time Wi-Fi Setup</div>',
  '        <ul class="guide-bullets">',
  '          <li>Slide the power switch on the left edge to <strong>ON</strong>, then join the <strong>SleepCoach-Setup</strong> Wi-Fi network from your phone or laptop.</li>',
  '          <li>Open <strong>192.168.4.1</strong> if the portal doesn&rsquo;t appear, tap <strong>Configure WiFi</strong>, select your <strong>2.4 GHz</strong> network, enter your password, and tap <strong>Save</strong>.</li>',
  '          <li>Once connected, your schedule appears with your <strong>6-digit pairing code</strong> in the bottom-right footer.</li>',
  '        </ul>',
  '      </div>',
  '      <div class="guide-step">',
  '        <div class="guide-step-title"><span class="guide-step-num">D2</span> Physical Button Controls (Main Screen)</div>',
  '        <ul class="guide-bullets">',
  '          <li><strong>Green Button:</strong> Short press toggles <em>Evening Wind-Down</em> / <em>Morning Anchors</em>. Hold <strong>2s</strong> for <strong>Force Sync</strong> (refreshes schedule, weather, daily quote, and Book Club progress without rebooting).</li>',
  '          <li><strong>White 1 (Left):</strong> Short press cycles to the next <em>Cognitive Shuffle</em> word.</li>',
  '          <li><strong>White 2 (Right):</strong> Short press opens the <strong>Book Club Reader</strong>. Hold <strong>2s</strong> to enter <em>Adjust Time Mode</em>.</li>',
  '        </ul>',
  '      </div>',
  '      <div class="guide-step">',
  '        <div class="guide-step-title"><span class="guide-step-num">D3</span> Book of the Month Reader</div>',
  '        <ul class="guide-bullets">',
  '          <li>Each month features a curated public-domain book split into <strong>4 weekly readings</strong> that unlock automatically.</li>',
  '          <li><strong>White 2 (Right):</strong> Next Page &nbsp;|&nbsp; <strong>White 1 (Left):</strong> Previous Page &nbsp;|&nbsp; <strong>Green:</strong> Back to main screen.</li>',
  '          <li>Text wraps cleanly on word boundaries with a live <strong>progress bar</strong> above the footer. Leaving and returning resumes right where you left off.</li>',
  '        </ul>',
  '      </div>',
  '      <div class="guide-step">',
  '        <div class="guide-step-title"><span class="guide-step-num">D4</span> Screen Saver &amp; Adjust Time Mode</div>',
  '        <ul class="guide-bullets">',
  '          <li><strong>Screen Saver:</strong> Activates automatically after <strong>5 minutes idle</strong> (or press <strong>Green + White 2</strong> together). Displays weather, daily art/quote, and the 4-segment Book Club bar (<code>■□□□</code>). Press any button to wake.</li>',
  '          <li><strong>Adjust Time:</strong> Hold <strong>White 2</strong> for <strong>2s</strong> until it double-beeps. Use <strong>White 1 (-15m)</strong> / <strong>White 2 (+15m)</strong> to adjust Wake Time, press <strong>Green</strong>, adjust Bedtime, and press <strong>Green</strong> to save to the cloud.</li>',
  '        </ul>',
  '      </div>',
  '      <div class="guide-footer-actions">',
  '        <a href="https://morningheavy.com/blogs/news/why-we-built-the-anti-tracking-sleep-app-inside-the-morning-heavy-companion-by-robert-the-morning-heavy-team" target="_blank" rel="noopener noreferrer" class="action-btn" style="text-decoration: none;">Read Full Science Essay ↗</a>',
  '        <button type="button" id="done-guide-btn" class="btn-primary" style="flex: 1;">Got It</button>',
  '      </div>',
  '    </div>',
  '  </div>',
  '  <script>',
  '    var guideModal = document.getElementById("guide-modal");',
  '    function openGuide() { guideModal.classList.add("open"); }',
  '    function closeGuide() { guideModal.classList.remove("open"); }',
  '    document.getElementById("open-guide-btn").addEventListener("click", openGuide);',
  '    document.getElementById("footer-guide-btn").addEventListener("click", openGuide);',
  '    document.getElementById("close-guide-btn").addEventListener("click", closeGuide);',
  '    document.getElementById("done-guide-btn").addEventListener("click", closeGuide);',
  '    guideModal.addEventListener("click", function(e) { if (e.target === guideModal) closeGuide(); });',
  '    document.addEventListener("keydown", function(e) { if (e.key === "Escape") closeGuide(); });',
  '    var FALLBACK_BANK = {',
  '      inspirational: [',
  '        { text: "Write it on your heart that every day is the best day in the year. He is rich who owns the day, and no one owns the day who allows it to be invaded with fret and anxiety. Finish every day and be done with it.", cite: "Ralph Waldo Emerson · Inspirational" },',
  '        { text: "With the new day comes new strength and new thoughts. Do not look back at yesterday with regret; focus your energy on the quiet opportunities right in front of you this morning.", cite: "Eleanor Roosevelt · Inspirational" }',
  '      ],',
  '      religion: [',
  '        { text: "Because of the Lord\u2019s great love we are not consumed, for his compassions never fail. They are new every morning; great is your faithfulness. I say to myself, The Lord is my portion; therefore I will wait for him.", cite: "Lamentations 3:22\u201324 · Scripture" },',
  '        { text: "Let the morning bring me word of your unfailing love, for I have put my trust in you. Show me the way I should go, for to you I entrust my life.", cite: "Psalm 143:8 · Scripture" }',
  '      ],',
  '      proverbs: [',
  '        { text: "The early morning has gold in its mouth. Whoever masters the first quiet hour of the day governs their attention rather than surrendering it to the noise of the crowd.", cite: "Traditional Proverb" },',
  '        { text: "Lose an hour in the morning, and you will spend all day looking for it. Order your steps early with stillness and clarity before the urgent demands of the world begin.", cite: "Richard Whately · Proverb" }',
  '      ],',
  '      philosophy: [',
  '        { text: "When you arise in the morning, think of what a precious privilege it is to be alive\u2014to breathe, to think, to enjoy, to love. Remember how much more productive it is to meet the day with gratitude than irritation.", cite: "Marcus Aurelius, Meditations · Philosophy" },',
  '        { text: "Begin at once to live, and count each separate day as a separate life. He who has prepared himself for the day ahead meets every event with a calm and unshaken mind.", cite: "Seneca, Letters from a Stoic · Philosophy" }',
  '      ]',
  '    };',
  '    var selectedReadingCats = ["inspirational"];',
  '    var readCatButtons = document.querySelectorAll(".read-pill[data-cat]");',
  '    var readNoneBtn = document.getElementById("read-none-btn");',
  '    function syncReadingPillsUI() {',
  '      var isNone = selectedReadingCats.length === 0;',
  '      readNoneBtn.classList.toggle("off", !isNone);',
  '      readNoneBtn.querySelector(".read-icon").innerHTML = isNone ? "&#10003;" : "&#10005;";',
  '      readCatButtons.forEach(function(btn) {',
  '        var cat = btn.getAttribute("data-cat");',
  '        var active = selectedReadingCats.indexOf(cat) !== -1;',
  '        btn.classList.toggle("off", !active);',
  '        btn.querySelector(".read-icon").innerHTML = active ? "&#10003;" : "&#10005;";',
  '      });',
  '      var box = document.getElementById("print-reading-container");',
  '      box.style.display = isNone ? "none" : "block";',
  '    }',
  '    readCatButtons.forEach(function(btn) {',
  '      btn.addEventListener("click", function() {',
  '        var cat = btn.getAttribute("data-cat");',
  '        var idx = selectedReadingCats.indexOf(cat);',
  '        if (idx === -1) {',
  '          selectedReadingCats.push(cat);',
  '        } else {',
  '          selectedReadingCats.splice(idx, 1);',
  '        }',
  '        syncReadingPillsUI();',
  '        renderQuotesToPrint(buildFallbackQuotes(selectedReadingCats));',
  '      });',
  '    });',
  '    readNoneBtn.addEventListener("click", function() {',
  '      selectedReadingCats = [];',
  '      syncReadingPillsUI();',
  '    });',
  '    function buildFallbackQuotes(cats) {',
  '      if (!cats || cats.length === 0) return [];',
  '      var pool = [];',
  '      cats.forEach(function(c) {',
  '        if (FALLBACK_BANK[c]) pool = pool.concat(FALLBACK_BANK[c]);',
  '      });',
  '      return pool.slice(0, 4);',
  '    }',
  '    function renderQuotesToPrint(quotes) {',
  '      var box = document.getElementById("print-reading-container");',
  '      if (!quotes || quotes.length === 0) {',
  '        box.style.display = "none";',
  '        return;',
  '      }',
  '      box.style.display = "block";',
  '      var mid = Math.ceil(quotes.length / 2);',
  '      var leftItems = quotes.slice(0, mid);',
  '      var rightItems = quotes.slice(mid);',
  '      function buildCol(items) {',
  '        return items.map(function(q) {',
  '          return "<div class=\\"print-quote-item\\"><span class=\\"print-quote-text\\">&ldquo;" + q.text + "&rdquo;</span><span class=\\"print-quote-cite\\">&mdash; " + q.cite + "</span></div>";',
  '        }).join("");',
  '      }',
  '      document.getElementById("print-reading-grid").innerHTML = "<div>" + buildCol(leftItems) + "</div><div>" + buildCol(rightItems) + "</div>";',
  '    }',
  '    syncReadingPillsUI();',
  '    renderQuotesToPrint(buildFallbackQuotes(selectedReadingCats));',
  '    var activePhase = "evening";',
  '    var bedtimeInput = document.getElementById("bedtime-input");',
  '    var waketimeInput = document.getElementById("waketime-input");',
  '    var tabEvening = document.getElementById("tab-evening");',
  '    var tabMorning = document.getElementById("tab-morning");',
  '    var eveningBar = document.getElementById("evening-input-bar");',
  '    var morningBar = document.getElementById("morning-input-bar");',
  '    var cycleRow = document.getElementById("cycle-suggestions-row");',
  '    var rec5WakeMin = 0;',
  '    var rec6WakeMin = 0;',
  '    var recBedMin = 0;',
  '    tabEvening.addEventListener("click", function() {',
  '      activePhase = "evening";',
  '      tabEvening.className = "seg-btn active-evening";',
  '      tabMorning.className = "seg-btn";',
  '      eveningBar.style.display = "flex";',
  '      morningBar.style.display = "none";',
  '      cycleRow.style.display = "none";',
  '      updateTimeline();',
  '    });',
  '    tabMorning.addEventListener("click", function() {',
  '      activePhase = "morning";',
  '      tabMorning.className = "seg-btn active-morning";',
  '      tabEvening.className = "seg-btn";',
  '      morningBar.style.display = "flex";',
  '      eveningBar.style.display = "none";',
  '      cycleRow.style.display = "flex";',
  '      updateTimeline();',
  '    });',
  '    var customizeToggle = document.getElementById("customize-toggle");',
  '    var filterDrawer = document.getElementById("filter-drawer");',
  '    customizeToggle.addEventListener("click", function() {',
  '      var isOpen = filterDrawer.classList.toggle("open");',
  '      document.getElementById("customize-arrow").innerHTML = isOpen ? "&#9652;" : "&#9662;";',
  '    });',
  '    var includeCaffeine = true;',
  '    var includeAlcohol = true;',
  '    var includeWorkout = false;',
  '    var includeNicotine = false;',
  '    function bindToggle(btnId, iconId, getter, setter) {',
  '      var btn = document.getElementById(btnId);',
  '      var icon = document.getElementById(iconId);',
  '      btn.addEventListener("click", function() {',
  '        var next = !getter();',
  '        setter(next);',
  '        btn.classList.toggle("off", !next);',
  '        icon.innerHTML = next ? "&#10003;" : "&#10005;";',
  '        updateTimeline();',
  '      });',
  '    }',
  '    bindToggle("toggle-caffeine", "icon-caffeine", function() { return includeCaffeine; }, function(v) { includeCaffeine = v; });',
  '    bindToggle("toggle-alcohol", "icon-alcohol", function() { return includeAlcohol; }, function(v) { includeAlcohol = v; });',
  '    bindToggle("toggle-workout", "icon-workout", function() { return includeWorkout; }, function(v) { includeWorkout = v; });',
  '    bindToggle("toggle-nicotine", "icon-nicotine", function() { return includeNicotine; }, function(v) { includeNicotine = v; });',
  '    function formatClock(totalMins) {',
  '      var t = ((totalMins % 1440) + 1440) % 1440;',
  '      var hours = Math.floor(t / 60);',
  '      var mins = t % 60;',
  '      var period = hours >= 12 ? "PM" : "AM";',
  '      hours = hours % 12 || 12;',
  '      return hours + ":" + (mins < 10 ? "0" : "") + mins + " " + period;',
  '    }',
  '    function toInputTime(totalMins) {',
  '      var t = ((totalMins % 1440) + 1440) % 1440;',
  '      var hours = Math.floor(t / 60);',
  '      var mins = t % 60;',
  '      return (hours < 10 ? "0" : "") + hours + ":" + (mins < 10 ? "0" : "") + mins;',
  '    }',
  '    function formatDuration(mins) {',
  '      var h = Math.floor(mins / 60);',
  '      var m = mins % 60;',
  '      return h + "h" + (m > 0 ? " " + m + "m" : "");',
  '    }',
  '    function renderRows(items, timeClass) {',
  '      var html = "";',
  '      items.forEach(function(item) {',
  '        html += "<div class=\\"timeline-item\\"><div class=\\"timeline-label-group\\"><span class=\\"timeline-title\\">" + item.title + "</span><span class=\\"timeline-sub\\">" + item.sub + "</span></div><span class=\\"timeline-time " + timeClass + "\\">" + item.time + "</span></div>";',
  '      });',
  '      return html;',
  '    }',
  '    function updateCalendarHref() {',
  '      var calBtn = document.getElementById("add-to-calendar-btn");',
  '      var params = new URLSearchParams({',
  '        bed: bedtimeInput.value,',
  '        wake: waketimeInput.value,',
  '        caff: includeCaffeine ? "1" : "0",',
  '        alc: includeAlcohol ? "1" : "0",',
  '        work: includeWorkout ? "1" : "0",',
  '        nic: includeNicotine ? "1" : "0",',
  '        tz: String(new Date().getTimezoneOffset())',
  '      });',
  '      calBtn.href = "/api/calendar.ics?" + params.toString();',
  '    }',
  '    function updateTimeline() {',
  '      updateCalendarHref();',
  '      var bParts = bedtimeInput.value.split(":");',
  '      var bedMin = parseInt(bParts[0], 10) * 60 + parseInt(bParts[1], 10);',
  '      var wParts = waketimeInput.value.split(":");',
  '      var wakeMin = parseInt(wParts[0], 10) * 60 + parseInt(wParts[1], 10);',
  '      rec5WakeMin = (bedMin + 15 + 450) % 1440;',
  '      rec6WakeMin = (bedMin + 15 + 540) % 1440;',
  '      recBedMin = ((wakeMin - 450 - 15) % 1440 + 1440) % 1440;',
  '      document.getElementById("cycle-5-btn").textContent = formatClock(rec5WakeMin) + " (7.5h \\u00b7 5 cycles)";',
  '      document.getElementById("cycle-6-btn").textContent = formatClock(rec6WakeMin) + " (9h \\u00b7 6 cycles)";',
  '      var timeInBed = ((wakeMin - bedMin) + 1440) % 1440;',
  '      if (timeInBed === 0) timeInBed = 1440;',
  '      var netSleepMin = Math.max(0, timeInBed - 15);',
  '      var banner = document.getElementById("sleep-duration-banner");',
  '      if (netSleepMin < 420) {',
  '        banner.className = "sleep-status-bar sleep-status-warn";',
  '        banner.innerHTML = "<span><strong>Low Sleep Alert:</strong> Lights out at " + formatClock(bedMin) + " and waking at " + formatClock(wakeMin) + " yields ~<strong>" + formatDuration(netSleepMin) + "</strong> of sleep (adults need 7+ hours).</span>" +',
  '          "<div class=\\"warn-action-row\\">" +',
  '          "<button type=\\"button\\" class=\\"mini-fix-btn\\" id=\\"fix-bed-btn\\">Move Bedtime to " + formatClock(recBedMin) + "</button>" +',
  '          "<button type=\\"button\\" class=\\"mini-fix-btn\\" id=\\"fix-wake-btn\\">Move Wake to " + formatClock(rec5WakeMin) + "</button>" +',
  '          "</div>";',
  '        document.getElementById("fix-bed-btn").addEventListener("click", function() {',
  '          bedtimeInput.value = toInputTime(recBedMin);',
  '          updateTimeline();',
  '        });',
  '        document.getElementById("fix-wake-btn").addEventListener("click", function() {',
  '          waketimeInput.value = toInputTime(rec5WakeMin);',
  '          updateTimeline();',
  '        });',
  '      } else {',
  '        banner.className = "sleep-status-bar sleep-status-ok";',
  '        banner.innerHTML = "<span>&#10003; Sleep window: <strong>~" + formatDuration(netSleepMin) + "</strong> (" + formatClock(bedMin) + " &rarr; " + formatClock(wakeMin) + ")</span><span style=\\"opacity: 0.85;\\">Meets 7h+ goal</span>";',
  '      }',
  '      document.getElementById("print-summary-line").textContent = "Bedtime: " + formatClock(bedMin) + "  |  Wake: " + formatClock(wakeMin) + "  (~" + formatDuration(netSleepMin) + " sleep)";',
  '      var eveningItems = [];',
  '      if (includeCaffeine) {',
  '        eveningItems.push({ title: "Caffeine Cutoff", sub: "-10h \\u2022 Protect slow-wave sleep", time: formatClock(bedMin - 600) });',
  '      }',
  '      if (includeAlcohol) {',
  '        eveningItems.push({ title: "Last Drink", sub: "-4h \\u2022 Allow alcohol clearance", time: formatClock(bedMin - 240) });',
  '      }',
  '      eveningItems.push({ title: "Final Meal", sub: "-3.5h \\u2022 Allow core temp to drop", time: formatClock(bedMin - 210) });',
  '      if (includeWorkout) {',
  '        eveningItems.push({ title: "Finish Intense Exercise", sub: "-3h \\u2022 Cool down before bed", time: formatClock(bedMin - 180) });',
  '      }',
  '      if (includeNicotine) {',
  '        eveningItems.push({ title: "Nicotine Cutoff", sub: "-3h \\u2022 Prevent REM disruption", time: formatClock(bedMin - 180) });',
  '      }',
  '      eveningItems.push({ title: "Taper Fluids", sub: "-2h \\u2022 Prevent night awakenings", time: formatClock(bedMin - 120) });',
  '      eveningItems.push({ title: "Dim Lights & Screens", sub: "-1.5h \\u2022 Cue melatonin release", time: formatClock(bedMin - 90) });',
  '      eveningItems.push({ title: "Lights Out", sub: "Target sleep onset", time: formatClock(bedMin) });',
  '      var morningItems = [',
  '        { title: "Sunlight & Water", sub: "+10m \\u2022 16 oz water & 10-15m outdoor light", time: formatClock(wakeMin + 10) },',
  '        { title: "Morning Movement", sub: "+25m \\u2022 10-20m brisk walk, mobility, or cold rinse", time: formatClock(wakeMin + 25) },',
  '        { title: "Phone Buffer Ends", sub: "+45m \\u2022 Safe window for screens", time: formatClock(wakeMin + 45) }',
  '      ];',
  '      if (includeCaffeine) {',
  '        morningItems.push({ title: "Caffeine & Protein Meal", sub: "+90m \\u2022 Coffee + 30g protein", time: formatClock(wakeMin + 90) });',
  '      } else {',
  '        morningItems.push({ title: "Protein Breakfast", sub: "+60m \\u2022 30g protein metabolic anchor", time: formatClock(wakeMin + 60) });',
  '      }',
  '      if (activePhase === "evening") {',
  '        document.getElementById("active-tab-results").innerHTML = renderRows(eveningItems, "time-evening");',
  '      } else {',
  '        document.getElementById("active-tab-results").innerHTML = renderRows(morningItems, "time-morning");',
  '      }',
  '      document.getElementById("print-evening-list").innerHTML = renderRows(eveningItems, "time-evening");',
  '      document.getElementById("print-morning-list").innerHTML = renderRows(morningItems, "time-morning");',
  '    }',
  '    document.getElementById("cycle-5-btn").addEventListener("click", function() {',
  '      waketimeInput.value = toInputTime(rec5WakeMin);',
  '      updateTimeline();',
  '    });',
  '    document.getElementById("cycle-6-btn").addEventListener("click", function() {',
  '      waketimeInput.value = toInputTime(rec6WakeMin);',
  '      updateTimeline();',
  '    });',
  '    bedtimeInput.addEventListener("change", updateTimeline);',
  '    waketimeInput.addEventListener("change", updateTimeline);',
  '    updateTimeline();',
  '    document.getElementById("print-routine-btn").addEventListener("click", async function() {',
  '      if (selectedReadingCats.length === 0) {',
  '        document.getElementById("print-reading-container").style.display = "none";',
  '        window.print();',
  '        return;',
  '      }',
  '      var btn = document.getElementById("print-routine-btn");',
  '      var label = document.getElementById("print-btn-label");',
  '      btn.disabled = true;',
  '      label.textContent = "Curating Reading...";',
  '      try {',
  '        var res = await fetch("/api/morning-reading", {',
  '          method: "POST",',
  '          headers: { "Content-Type": "application/json" },',
  '          body: JSON.stringify({ categories: selectedReadingCats })',
  '        });',
  '        if (!res.ok) throw new Error("Edge fetch failed");',
  '        var data = await res.json();',
  '        if (data.quotes && data.quotes.length > 0) {',
  '          renderQuotesToPrint(data.quotes);',
  '        } else {',
  '          renderQuotesToPrint(buildFallbackQuotes(selectedReadingCats));',
  '        }',
  '      } catch (e) {',
  '        renderQuotesToPrint(buildFallbackQuotes(selectedReadingCats));',
  '      } finally {',
  '        btn.disabled = false;',
  '        label.textContent = "Print Bedside Card";',
  '        window.print();',
  '      }',
  '    });',
  '    document.getElementById("sync-e1001-btn").addEventListener("click", async function() {',
  '      var codeInput = document.getElementById("e1001-code-input");',
  '      var code = codeInput.value.trim();',
  '      var btn = document.getElementById("sync-e1001-btn");',
  '      var label = document.getElementById("sync-e1001-label");',
  '      var status = document.getElementById("e1001-sync-status");',
  '      if (!/^\\d{6}$/.test(code)) {',
  '        status.className = "e1001-status error";',
  '        status.style.display = "block";',
  '        status.textContent = "Enter a 6-digit pairing code (e.g., 123456).";',
  '        return;',
  '      }',
  '      btn.disabled = true;',
  '      label.textContent = "Syncing...";',
  '      status.style.display = "none";',
  '      try {',
  '        var changedSinceSync = (window.e1001LastBed && bedtimeInput.value !== window.e1001LastBed) || (window.e1001LastWake && waketimeInput.value !== window.e1001LastWake);',
  '        if (!window.e1001Dirty && !changedSinceSync) {',
  '          var pullRes = await fetch("/api/relay/pull?code=" + encodeURIComponent(code));',
  '          var d = await pullRes.json();',
  '          if (!pullRes.ok) throw new Error(d.error || "No saved schedule found");',
  '          if (d.bed || d.sleep) bedtimeInput.value = d.bed || d.sleep;',
  '          if (d.wake) waketimeInput.value = d.wake;',
  '          if (typeof d.caff === "boolean") includeCaffeine = d.caff;',
  '          if (typeof d.alc === "boolean") includeAlcohol = d.alc;',
  '          if (typeof d.work === "boolean") includeWorkout = d.work;',
  '          if (typeof d.nic === "boolean") includeNicotine = d.nic;',
  '          if (Array.isArray(d.readingCats)) {',
  '            document.querySelectorAll(".read-pill[data-cat]").forEach(function(el) {',
  '              var on = d.readingCats.indexOf(el.getAttribute("data-cat")) !== -1;',
  '              el.classList.toggle("off", !on);',
  '              var ic = el.querySelector(".read-icon");',
  '              if (ic) ic.innerHTML = on ? "&#10003;" : "&#10005;";',
  '            });',
  '            var noneBtn = document.getElementById("read-none-btn");',
  '            if (noneBtn) {',
  '              var isNone = d.readingCats.length === 0;',
  '              noneBtn.classList.toggle("off", !isNone);',
  '              var nic = noneBtn.querySelector(".read-icon");',
  '              if (nic) nic.innerHTML = isNone ? "&#10003;" : "&#10005;";',
  '            }',
  '          }',
  '          window.e1001Pulling = true;',
  '          bedtimeInput.dispatchEvent(new Event("change", { bubbles: true }));',
  '          waketimeInput.dispatchEvent(new Event("change", { bubbles: true }));',
  '          window.e1001Pulling = false;',
  '          window.e1001Dirty = false; window.e1001LastBed = bedtimeInput.value; window.e1001LastWake = waketimeInput.value;',
  '          status.className = "e1001-status";',
  '          status.style.display = "block";',
  '          status.textContent = "Pulled from code " + code + " (Bed " + (d.bed || d.sleep || "--") + ", Wake " + (d.wake || "--") + ").";',
  '        } else {',
  '          var res = await fetch("/api/relay/publish", {',
  '            method: "POST",',
  '            headers: { "Content-Type": "application/json" },',
  '            body: JSON.stringify({',
  '              code: code,',
  '              bed: bedtimeInput.value,',
  '              wake: waketimeInput.value,',
  '              caff: includeCaffeine,',
  '              alc: includeAlcohol,',
  '              work: includeWorkout,',
  '              nic: includeNicotine,',
  '              readingCats: Array.from(document.querySelectorAll(".read-pill[data-cat]:not(.off)")).map(function(el) { return el.getAttribute("data-cat"); })',
  '            })',
  '          });',
  '          var data = await res.json();',
  '          if (!res.ok) throw new Error(data.error || "Sync failed");',
  '          window.e1001Dirty = false; window.e1001LastBed = bedtimeInput.value; window.e1001LastWake = waketimeInput.value;',
  '          status.className = "e1001-status";',
  '          status.style.display = "block";',
  '          status.textContent = "Sent to code " + code + ". Your E1001 will update on its next check-in (or reboot).";',
  '        }',
  '      } catch (e) {',
  '        status.className = "e1001-status error";',
  '        status.style.display = "block";',
  '        status.textContent = "Sync error: " + e.message;',
  '      } finally {',
  '        btn.disabled = false;',
  '        label.textContent = "Sync E1001";',
  '      }',
  '    });',
  '    window.e1001Dirty = false; window.e1001LastBed = bedtimeInput.value; window.e1001LastWake = waketimeInput.value;',
  '    document.querySelectorAll(".read-pill").forEach(function(el) { el.addEventListener("click", function() { window.e1001Dirty = true; }); });',
  '    ["bedtime-input", "waketime-input", "toggle-caffeine", "toggle-alcohol", "toggle-workout", "toggle-nicotine"].forEach(function(id) {',
  '      var el = document.getElementById(id);',
  '      if (el) {',
  '        el.addEventListener("input", function() { if (!window.e1001Pulling) window.e1001Dirty = true; });',
  '        el.addEventListener("change", function() { if (!window.e1001Pulling) window.e1001Dirty = true; });',
  '      }',
  '    });',
  '    document.getElementById("add-to-calendar-btn").addEventListener("click", function() {',
  '      updateCalendarHref();',
  '      if (/Android/i.test(navigator.userAgent)) {',
  '        document.getElementById("android-cal-hint").style.display = "block";',
  '      }',
  '    });',
  '    var NOUNS = ["Velvet cushion", "Pine needle", "Lighthouse", "Amber jar", "Morning dew", "Saddle stitch", "Willow bark", "Copper kettle", "River pebble", "Cedar box", "Folded linen", "Driftwood", "Clay teapot", "Fern leaf", "Mossy stone", "Canvas sail", "Warm wool", "Paper crane", "Silver coin", "Acorn cap"];',
  '    var shuffleInterval = null;',
  '    var shuffleDisplay = document.getElementById("shuffle-display");',
  '    var shuffleToggle = document.getElementById("shuffle-toggle-btn");',
  '    function pickNoun() { shuffleDisplay.textContent = NOUNS[Math.floor(Math.random() * NOUNS.length)]; }',
  '    shuffleToggle.addEventListener("click", function() {',
  '      if (shuffleInterval) { clearInterval(shuffleInterval); shuffleInterval = null; shuffleToggle.textContent = "Start Shuffle"; }',
  '      else { pickNoun(); shuffleInterval = setInterval(pickNoun, 5000); shuffleToggle.textContent = "Pause Shuffle"; }',
  '    });',
  '    document.getElementById("shuffle-next-btn").addEventListener("click", pickNoun);',
  '    var purgeInput = document.getElementById("purge-input");',
  '    document.getElementById("dissolve-btn").addEventListener("click", function() {',
  '      purgeInput.style.transition = "opacity 0.6s ease"; purgeInput.style.opacity = "0";',
  '      setTimeout(function() { purgeInput.value = ""; purgeInput.style.opacity = "1"; }, 600);',
  '    });',
  '    document.getElementById("download-purge-btn").addEventListener("click", function() {',
  '      var text = purgeInput.value.trim(); if (!text) return;',
  '      var timeStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });',
  '      var fileData = "MORNING HEAVY - MIND PURGE OFFLOAD\\nTime: " + timeStr + "\\n\\nNOTES:\\n" + text;',
  '      var blob = new Blob([fileData], { type: "text/plain;charset=utf-8" });',
  '      var a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "morning-heavy-purge-" + Date.now() + ".txt"; a.click(); URL.revokeObjectURL(a.href);',
  '    });',
  '    document.getElementById("email-purge-btn").addEventListener("click", function() {',
  '      var text = purgeInput.value.trim(); if (!text) return;',
  '      window.location.href = "mailto:?subject=" + encodeURIComponent("Morning Heavy - Mind Purge Offload") + "&body=" + encodeURIComponent(text);',
  '    });',
  '    var currentRating = 0; var currentStruggle = "";',
  '    var stars = document.querySelectorAll(".star-btn");',
  '    stars.forEach(function(star) {',
  '      star.addEventListener("click", function() {',
  '        currentRating = parseInt(star.getAttribute("data-value"), 10);',
  '        stars.forEach(function(s) { s.classList.toggle("active", parseInt(s.getAttribute("data-value"), 10) <= currentRating); });',
  '        document.getElementById("struggle-chips").style.display = "block";',
  '        document.getElementById("get-advice-btn").style.display = "block";',
  '      });',
  '    });',
  '    var chips = document.querySelectorAll(".chip-btn");',
  '    chips.forEach(function(chip) {',
  '      chip.addEventListener("click", function() {',
  '        chips.forEach(function(c) { c.classList.remove("selected"); });',
  '        chip.classList.add("selected");',
  '        currentStruggle = chip.getAttribute("data-reason");',
  '      });',
  '    });',
  '    document.getElementById("get-advice-btn").addEventListener("click", async function() {',
  '      var btn = document.getElementById("get-advice-btn"); btn.disabled = true; btn.textContent = "Formulating Action Protocol...";',
  '      try {',
  '        var res = await fetch("/api/feedback-advice", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rating: currentRating, struggle: currentStruggle || "General Check-in" }) });',
  '        if (res.status === 401 || !res.ok) { document.getElementById("advice-output-box").style.display = "none"; return; }',
  '        var data = await res.json(); if (!data || !data.advice) { document.getElementById("advice-output-box").style.display = "none"; return; }',
  '        document.getElementById("advice-text").textContent = data.advice; document.getElementById("advice-output-box").style.display = "block";',
  '      } catch (e) {',
  '        document.getElementById("advice-text").textContent = "Step out of bed into low ambient light for 15 minutes. Reset with slow physiological sighs."; document.getElementById("advice-output-box").style.display = "block";',
  '      } finally { btn.disabled = false; btn.textContent = "Update Action Protocol"; }',
  '    });',
  '    document.getElementById("download-advice-btn").addEventListener("click", function() {',
  '      var advice = document.getElementById("advice-text").textContent;',
  '      var blob = new Blob([advice], { type: "text/plain;charset=utf-8" });',
  '      var a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "morning-heavy-protocol-" + Date.now() + ".txt"; a.click(); URL.revokeObjectURL(a.href);',
  '    });',
  '    document.getElementById("email-advice-btn").addEventListener("click", function() {',
  '      var advice = document.getElementById("advice-text").textContent;',
  '      window.location.href = "mailto:?subject=" + encodeURIComponent("Morning Heavy - Rest Protocol") + "&body=" + encodeURIComponent(advice);',
  '    });',
  '    document.getElementById("luna-ask-btn").addEventListener("click", async function() {',
  '      var input = document.getElementById("luna-query"); var out = document.getElementById("luna-output"); var val = input.value.trim(); if (!val) return;',
  '      out.style.display = "block"; out.textContent = "Consulting circadian models...";',
  '      try {',
  '        var res = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: val }) });',
  '        var data = await res.json(); out.textContent = data.response; input.value = "";',
  '      } catch (e) { out.textContent = "Take two deep nasal breaths and release slowly through the mouth."; }',
  '    });',
  '  </script>',
  '<div id="authModal" style="display:none;position:fixed;inset:0;z-index:9999;background:rgba(2,6,23,0.72);backdrop-filter:blur(4px);align-items:center;justify-content:center;padding:16px;">',
  '  <div style="background:#0f172a;border:1px solid rgba(148,163,184,0.25);border-radius:16px;max-width:400px;width:100%;padding:24px;color:#f8fafc;box-shadow:0 20px 50px rgba(0,0,0,0.45);position:relative;">',
  '    <button id="authClose" type="button" aria-label="Close" style="position:absolute;top:14px;right:14px;background:none;border:none;color:#94a3b8;font-size:20px;cursor:pointer;">&times;</button>',
  '    <h3 style="margin:0 0 8px 0;font-size:18px;">Sign in to Morning Heavy</h3>',
  '    <p style="margin:0 0 16px 0;font-size:13px;color:#94a3b8;line-height:1.5;">Enter your email and we will send a one-time magic link. No password required.</p>',
  '    <form id="authForm" style="display:flex;flex-direction:column;gap:10px;">',
  '      <input id="authEmail" type="email" required placeholder="you@example.com" style="width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1px solid rgba(148,163,184,0.3);background:#1e293b;color:#f8fafc;font-size:14px;" />',
  '      <button id="authSubmit" type="submit" style="padding:10px 14px;border-radius:8px;border:none;background:#0ea5e9;color:#ffffff;font-size:14px;font-weight:600;cursor:pointer;">Send Sign-In Link</button>',
  '    </form>',
  '    <div id="authStatus" style="margin-top:12px;font-size:13px;color:#38bdf8;min-height:18px;"></div>',
  '  </div>',
  '</div>',
  '<script>',
  '(function() {',
  '  var btn = document.getElementById("authBtn");',
  '  var modal = document.getElementById("authModal");',
  '  var closeBtn = document.getElementById("authClose");',
  '  var form = document.getElementById("authForm");',
  '  var emailInput = document.getElementById("authEmail");',
  '  var submitBtn = document.getElementById("authSubmit");',
  '  var statusEl = document.getElementById("authStatus");',
  '  var currentUser = null;',
  '  function renderBtn() {',
  '    if (!btn) return;',
  '    if (currentUser && currentUser.email) {',
  '      var short = currentUser.email.split("@")[0];',
  '      btn.textContent = short + " · Sign Out";',
  '      btn.title = "Signed in as " + currentUser.email + " (click to sign out)";',
  '    } else {',
  '      btn.textContent = "Sign In";',
  '      btn.title = "Sign in with email magic link";',
  '    }',
  '  }',
  '  function addLockPills() {',
  '    if (document.querySelector(".mh-lock-pill")) return;',
  '    var targets = [',
  '      { match: "Rest Efficacy Check-in", msg: "Sign in to generate your personalized AI Action Protocol." },',
  '      { match: "Luna: On-Edge Sleep Coach", msg: "Sign in to ask Luna a circadian question." }',
  '    ];',
  '    targets.forEach(function(t) {',
  '      var els = Array.prototype.slice.call(document.querySelectorAll("h2, h3, h4, .card-title"));',
  '      var hit = els.find(function(el) { return (el.textContent || "").indexOf(t.match) !== -1; });',
  '      if (hit) {',
  '        var pill = document.createElement("button");',
  '        pill.type = "button";',
  '        pill.className = "mh-lock-pill";',
  '        pill.textContent = "Sign in";',
  '        pill.style.cssText = "margin-left:8px;padding:2px 8px;border-radius:999px;border:1px solid rgba(56,189,248,0.35);background:rgba(14,165,233,0.12);color:#7dd3fc;font-size:11px;font-weight:600;cursor:pointer;vertical-align:middle;display:none;";',
  '        pill.addEventListener("click", function() { if (window.__mhOpenAuthModal) window.__mhOpenAuthModal(t.msg); });',
  '        hit.appendChild(pill);',
  '      }',
  '    });',
  '    var bookLink = Array.prototype.slice.call(document.querySelectorAll("a")).find(function(a) { return /Book Club/.test(a.textContent || ""); });',
  '    if (bookLink && !bookLink.querySelector(".mh-lock-pill")) {',
  '      var bp = document.createElement("span");',
  '      bp.className = "mh-lock-pill";',
  '      bp.style.cssText = "font-size:10px;color:#7dd3fc;display:none;";',
  '      bp.textContent = " (Sign in)";',
  '      bookLink.appendChild(bp);',
  '    }',
  '  }',
  '  window.__mhOpenUpgradeModal = function(customMsg) {',
  '    var existing = document.getElementById("mhUpgradeModal");',
  '    if (!existing) {',
  '      existing = document.createElement("div");',
  '      existing.id = "mhUpgradeModal";',
  '      existing.style.cssText = "position:fixed;inset:0;background:rgba(3,7,18,0.82);backdrop-filter:blur(4px);z-index:1100;display:flex;align-items:center;justify-content:center;padding:16px;";',
  '      existing.innerHTML = "<div style=\\\"max-width:420px;width:100%;background:#0f172a;border:1px solid rgba(56,189,248,0.35);border-radius:14px;padding:22px;color:#e2e8f0;box-shadow:0 20px 50px rgba(0,0,0,0.6);\\\"><div style=\\\"display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;\\\"><h3 style=\\\"margin:0;font-size:17px;color:#f8fafc;\\\">Become a Club Member</h3><button type=\\\"button\\\" id=\\\"mhUpgradeClose\\\" style=\\\"background:none;border:none;color:#94a3b8;font-size:20px;cursor:pointer;line-height:1;\\\">&times;</button></div><p id=\\\"mhUpgradeMsg\\\" style=\\\"margin:0 0 12px;font-size:13px;line-height:1.5;color:#cbd5e1;\\\"></p><ul style=\\\"margin:0 0 16px;padding-left:18px;font-size:12.5px;line-height:1.6;color:#cbd5e1;\\\"><li>Unlimited Luna AI Sleep Coach messages</li><li>Unlimited personalized AI Action Protocols</li><li>Full Book of the Month archive</li><li><strong>Included free</strong> for all E1001 hardware owners</li></ul><p style=\\\"margin:0 0 12px;font-size:12px;line-height:1.45;color:#7dd3fc;\\\"><strong>Tip:</strong> Check out with the same email address you use to sign in here so your Club Member access activates automatically.</p><div style=\\\"display:flex;gap:10px;\\\"><a id=\\\"mhJoinBtn\\\" href=\\\"https://morningheavy.com/cart/add?id=53720720638183&quantity=1&selling_plan=6793855207&return_to=/checkout\\\" target=\\\"_blank\\\" rel=\\\"noopener noreferrer\\\" style=\\\"flex:1;text-align:center;padding:10px 14px;border-radius:8px;background:#0ea5e9;color:#fff;font-weight:600;font-size:13px;text-decoration:none;\\\">Join Morning Heavy Club</a><button type=\\\"button\\\" id=\\\"mhUpgradeLater\\\" style=\\\"padding:10px 14px;border-radius:8px;background:rgba(148,163,184,0.12);border:1px solid rgba(148,163,184,0.25);color:#cbd5e1;font-size:13px;cursor:pointer;\\\">Maybe later</button></div></div>";',
  '      document.body.appendChild(existing);',
  '      document.getElementById("mhUpgradeClose").addEventListener("click", function() { existing.style.display = "none"; });',
  '      document.getElementById("mhUpgradeLater").addEventListener("click", function() { existing.style.display = "none"; });',
  '      var mhJoin = document.getElementById("mhJoinBtn");',
  '      if (mhJoin) mhJoin.addEventListener("click", function() { var em = (currentUser && currentUser.email) ? encodeURIComponent(currentUser.email) : ""; this.href = "https://morningheavy.com/cart/add?id=53720720638183&quantity=1&selling_plan=6793855207&return_to=" + encodeURIComponent("/checkout" + (em ? "?checkout[email]=" + em : "")); });',
  '      existing.addEventListener("click", function(e) { if (e.target === existing) existing.style.display = "none"; });',
  '    }',
  '    var msgEl = document.getElementById("mhUpgradeMsg");',
  '    if (msgEl) msgEl.textContent = customMsg || "You have reached your free daily AI limit. Become a Club Member (or pair an E1001) for unlimited access.";',
  '    existing.style.display = "flex";',
  '  };',
  '  function syncTierUI() {',
  '    var oldBadge = document.getElementById("mhTierBadge");',
  '    if (oldBadge) oldBadge.remove();',
  '    document.querySelectorAll(".mh-quota-note").forEach(function(el) { el.remove(); });',
  '    if (!currentUser || !currentUser.email) return;',
  '    var isClub = currentUser.tier === "club_member" || currentUser.e1001Owner === true;',
  '    if (btn && btn.parentNode) {',
  '      var badge = document.createElement("span");',
  '      badge.id = "mhTierBadge";',
  '      badge.textContent = isClub ? "Club Member" : "Free";',
  '      badge.style.cssText = isClub ? "margin-left:8px;padding:3px 9px;border-radius:999px;font-size:11px;font-weight:600;background:rgba(56,189,248,0.16);border:1px solid rgba(56,189,248,0.45);color:#7dd3fc;vertical-align:middle;" : "margin-left:8px;padding:3px 9px;border-radius:999px;font-size:11px;font-weight:600;background:rgba(148,163,184,0.12);border:1px solid rgba(148,163,184,0.3);color:#cbd5e1;vertical-align:middle;cursor:pointer;";',
  '      if (!isClub) badge.addEventListener("click", function() { window.__mhOpenUpgradeModal("Free accounts include 3 daily Luna messages and 1 AI Action Protocol. Become a Club Member for unlimited access."); });',
  '      btn.parentNode.insertBefore(badge, btn.nextSibling);',
  '    }',
  '    if (!isClub && currentUser.usage && currentUser.usage.limits) {',
  '      var chatLeft = Math.max(0, (currentUser.usage.limits.chat || 3) - (currentUser.usage.chat || 0));',
  '      var advLeft = Math.max(0, (currentUser.usage.limits.advice || 1) - (currentUser.usage.advice || 0));',
  '      var addNote = function(match, text) {',
  '        var els = Array.prototype.slice.call(document.querySelectorAll("h2, h3, h4, .card-title"));',
  '        var hit = els.find(function(el) { return (el.textContent || "").indexOf(match) !== -1; });',
  '        if (hit && hit.parentNode) {',
  '          var n = document.createElement("div");',
  '          n.className = "mh-quota-note";',
  '          n.style.cssText = "font-size:11.5px;color:#94a3b8;margin:4px 0 6px;";',
  '          n.textContent = text;',
  '          hit.parentNode.insertBefore(n, hit.nextSibling);',
  '        }',
  '      };',
  '      addNote("Luna: On-Edge Sleep Coach", chatLeft + "/" + (currentUser.usage.limits.chat || 3) + " free Luna messages left today");',
  '      addNote("Rest Efficacy Check-in", advLeft + "/" + (currentUser.usage.limits.advice || 1) + " free AI protocol left today");',
  '    }',
  '  }',
  '  function syncAuthUX() {',
  '    addLockPills();',
  '    var signedOut = !(currentUser && currentUser.email);',
  '    document.body.classList.toggle("mh-signed-out", signedOut);',
  '    var adviceBtn = document.getElementById("get-advice-btn");',
  '    if (adviceBtn) adviceBtn.textContent = signedOut ? "Sign in for AI Protocol" : "Update Action Protocol";',
  '    var syncBtns = Array.prototype.slice.call(document.querySelectorAll("button")).filter(function(b) { return /Sync E1001/.test(b.textContent || ""); });',
  '    syncBtns.forEach(function(b) {',
  '      var lbl = b.querySelector("#sync-e1001-label"); if (lbl) lbl.textContent = signedOut ? "Sign in to Sync E1001" : "Sync E1001"; else b.textContent = signedOut ? "Sign in to Sync E1001" : "Sync E1001";',
  '      if (!b.dataset.mhAuthWired) {',
  '        b.dataset.mhAuthWired = "1";',
  '        b.addEventListener("click", function(e) {',
  '          if (!(currentUser && currentUser.email)) {',
  '            e.preventDefault();',
  '            e.stopImmediatePropagation();',
  '            if (window.__mhOpenAuthModal) window.__mhOpenAuthModal("Sign in to sync your E1001 device.");',
  '          }',
  '        }, true);',
  '      }',
  '    });',
  '    var banner = document.getElementById("mhAuthBanner");',
  '    if (signedOut && !banner && !sessionStorage.getItem("mhBannerDismissed")) {',
  '      banner = document.createElement("div");',
  '      banner.id = "mhAuthBanner";',
  '      banner.style.cssText = "max-width:1100px;margin:10px auto 0;padding:8px 14px;border-radius:10px;background:rgba(14,165,233,0.12);border:1px solid rgba(56,189,248,0.3);color:#e0f2fe;font-size:12.5px;display:flex;align-items:center;justify-content:space-between;gap:12px;";',
  '      banner.innerHTML = "<span>Using local-only mode. <a href=\\\"#\\\" id=\\\"mhBannerSignIn\\\" style=\\\"color:#38bdf8;font-weight:600;text-decoration:underline;\\\">Sign in free</a> to unlock Luna AI Coach, AI Protocols, E1001 Sync, and Book Club.</span><button type=\\\"button\\\" id=\\\"mhBannerClose\\\" aria-label=\\\"Dismiss\\\" style=\\\"background:none;border:none;color:#94a3b8;font-size:16px;cursor:pointer;line-height:1;\\\">&times;</button>";',
  '      var hdr = document.querySelector("header");',
  '      if (hdr && hdr.parentNode) hdr.parentNode.insertBefore(banner, hdr.nextSibling);',
  '      var bs = document.getElementById("mhBannerSignIn");',
  '      if (bs) bs.addEventListener("click", function(e) { e.preventDefault(); if (window.__mhOpenAuthModal) window.__mhOpenAuthModal("Sign in free to unlock AI Coach, Protocols, E1001 Sync, and Book Club."); });',
  '      var bc = document.getElementById("mhBannerClose");',
  '      if (bc) bc.addEventListener("click", function() { sessionStorage.setItem("mhBannerDismissed", "1"); banner.remove(); });',
  '    } else if (!signedOut && banner) { banner.remove(); }',
  '    var pills = document.querySelectorAll(".mh-lock-pill");',
  '    pills.forEach(function(el) { el.style.display = signedOut ? "inline-flex" : "none"; });',
  '  }',
  '  fetch("/api/auth/me", { credentials: "same-origin" })',
  '    .then(function(r) { return r.ok ? r.json() : null; })',
  '    .then(function(d) { currentUser = d && d.user ? d.user : null; renderBtn(); syncAuthUX(); syncTierUI(); })',
  '    .catch(function() {});',
  '  if (btn) btn.addEventListener("click", function() {',
  '    if (currentUser) {',
  '      fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).then(function() {',
  '        currentUser = null;',
  '        renderBtn(); syncAuthUX(); syncTierUI();',
  '      });',
  '    } else {',
  '      statusEl.textContent = "";',
  '      modal.style.display = "flex";',
  '      setTimeout(function() { if (emailInput) emailInput.focus(); }, 50);',
  '    }',
  '  });',
  '  window.__mhOpenAuthModal = function(msg) { statusEl.style.color = "#38bdf8"; statusEl.textContent = msg || "Sign in to save data or use AI features."; modal.style.display = "flex"; setTimeout(function() { if (emailInput) emailInput.focus(); }, 50); };',
  '  var _origFetch = window.fetch;',
  '  window.fetch = function() { return _origFetch.apply(this, arguments).then(function(res) { if (res.status === 401 && arguments[0] && String(arguments[0]).indexOf("/api/auth/me") === -1) { window.__mhOpenAuthModal(); } else if (res.status === 402 && window.__mhOpenUpgradeModal) { res.clone().json().then(function(d) { window.__mhOpenUpgradeModal(d && d.error ? d.error : null); }).catch(function() { window.__mhOpenUpgradeModal(); }); } return res; }); };',
  '  if (closeBtn) closeBtn.addEventListener("click", function() { modal.style.display = "none"; });',
  '  if (modal) modal.addEventListener("click", function(e) { if (e.target === modal) modal.style.display = "none"; });',
  '  if (form) form.addEventListener("submit", function(e) {',
  '    e.preventDefault();',
  '    var email = (emailInput.value || "").trim();',
  '    if (!email) return;',
  '    submitBtn.disabled = true;',
  '    submitBtn.textContent = "Sending...";',
  '    statusEl.style.color = "#38bdf8";',
  '    statusEl.textContent = "";',
  '    fetch("/api/auth/request-link", {',
  '      method: "POST",',
  '      headers: { "Content-Type": "application/json" },',
  '      body: JSON.stringify({ email: email })',
  '    })',
  '      .then(function(r) { return r.json(); })',
  '      .then(function(d) {',
  '        if (d.ok) {',
  '          statusEl.textContent = "Check your email for your sign-in link!";',
  '          form.reset();',
  '        } else {',
  '          statusEl.style.color = "#f87171";',
  '          statusEl.textContent = d.error || "Could not send link.";',
  '        }',
  '      })',
  '      .catch(function() {',
  '        statusEl.style.color = "#f87171";',
  '        statusEl.textContent = "Network error. Please try again.";',
  '      })',
  '      .finally(function() {',
  '        submitBtn.disabled = false;',
  '        submitBtn.textContent = "Send Sign-In Link";',
  '      });',
  '  });',
  '})();',
  '</script>',
  '<script>',
  '(function(){',
  '  var nsPrev = "";',
  '  var nsInput = document.getElementById("ns-input");',
  '  var nsRun = document.getElementById("ns-run-btn");',
  '  var nsStatus = document.getElementById("ns-status");',
  '  var nsResult = document.getElementById("ns-result");',
  '  var nsReplay = document.getElementById("ns-replay-btn");',
  '  if (!nsRun || !nsInput) return;',
  '  document.querySelectorAll(".ns-chip").forEach(function(btn){',
  '    btn.addEventListener("click", function(){ nsInput.value = btn.getAttribute("data-text") || ""; });',
  '  });',
  '  function renderTimeline(items){',
  '    var box = document.getElementById("ns-timeline"); box.innerHTML = "";',
  '    (items || []).forEach(function(it){',
  '      var c = it.impact === "good" ? "#10b981" : (it.impact === "rough" ? "#f59e0b" : "#94a3b8");',
  '      var row = document.createElement("div");',
  '      row.style.cssText = "padding:8px 10px;border-left:3px solid " + c + ";background:rgba(30,41,59,0.55);border-radius:6px;font-size:0.8rem;line-height:1.4;";',
  '      var hdr = document.createElement("div");',
  '      hdr.style.cssText = "font-size:0.72rem;font-weight:700;color:" + c + ";margin-bottom:2px;";',
  '      hdr.textContent = (it.time || "") + " — " + (it.system || "System");',
  '      var body = document.createElement("div");',
  '      body.style.color = "#e2e8f0";',
  '      body.textContent = it.event || "";',
  '      row.appendChild(hdr); row.appendChild(body); box.appendChild(row);',
  '    });',
  '  }',
  '  nsRun.addEventListener("click", function(){',
  '    var txt = (nsInput.value || "").trim();',
  '    if (!txt) { nsInput.focus(); return; }',
  '    nsRun.disabled = true; nsStatus.style.display = "block"; nsStatus.textContent = "Running biology simulation...";',
  '    fetch("/api/night-shift", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ logText: txt, previousLog: nsPrev }) })',
  '      .then(function(r){ return r.json(); })',
  '      .then(function(d){',
  '        if (d.error) { nsStatus.textContent = d.error + (d.detail ? ": " + d.detail : ""); return; }',
  '        nsStatus.style.display = "none"; nsResult.style.display = "block";',
  '        document.getElementById("ns-headline").textContent = d.headline || "Tonight\\x27s Run";',
  '        document.getElementById("ns-score").textContent = "Score: " + (d.sleepScore != null ? d.sleepScore : "--");',
  '        document.getElementById("ns-forecast").textContent = d.morningForecast || "";',
  '        document.getElementById("ns-tweak").textContent = d.oneHabitTweak || "";',
  '        renderTimeline(d.timeline);',
  '        nsPrev = txt;',
  '      })',
  '      .catch(function(){ nsStatus.textContent = "Could not reach /api/night-shift."; })',
  '      .finally(function(){ nsRun.disabled = false; });',
  '  });',
  '  if (nsReplay) nsReplay.addEventListener("click", function(){',
  '    var tw = (document.getElementById("ns-tweak").textContent || "").trim();',
  '    if (tw) nsInput.value = (nsPrev ? nsPrev + " — Tweak: " : "") + tw;',
  '    nsInput.focus();',
  '  });',
  '})();',
  '</script>',
  '  <script>',
  '    if ("serviceWorker" in navigator) { window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {})); }',
  '    (function () {',
  '      const btn = document.getElementById("pwa-install-btn");',
  '      if (!btn) return;',
  '      const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;',
  '      if (isStandalone) { btn.style.display = "none"; return; }',
  '      const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;',
  '      let deferredPrompt = null;',
  '      window.addEventListener("beforeinstallprompt", (e) => {',
  '        e.preventDefault();',
  '        deferredPrompt = e;',
  '        btn.style.display = "inline-flex";',
  '      });',
  '      if (isIOS) {',
  '        btn.style.display = "inline-flex";',
  '      }',
  '      btn.addEventListener("click", async () => {',
  '        if (deferredPrompt) {',
  '          deferredPrompt.prompt();',
  '          await deferredPrompt.userChoice;',
  '          deferredPrompt = null;',
  '          btn.style.display = "none";',
  '        } else if (isIOS) {',
  '          alert("To install Morning Heavy on your iPhone: 1. Tap Share in Safari. 2. Tap Add to Home Screen.");',
  '        } else {',
  '          alert("To install Morning Heavy:\\n• Safari (Mac): File → Add to Dock\\n• Chrome/Edge: Click the Install icon in the address bar (or Menu → Install app)");',
  '        }',
  '      });',
  '      window.addEventListener("appinstalled", () => {',
  '        btn.style.display = "none";',
  '        deferredPrompt = null;',
  '      });',
  '    })();',
  '  </script>',
  '</body>',
  '</html>'
].join('\n');