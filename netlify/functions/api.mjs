// 전교임원선거 결과 수합 - 서버 기능 (Netlify Functions + Netlify Blobs)
// 제작자: 박종우(pjwjjon@hanmail.net)
import { getStore } from "@netlify/blobs";

const SLOTS = 3; // 0: 6학년 회장, 1: 6학년 부회장, 2: 5학년 부회장

const DEFAULT_CONFIG = {
  title: "2027학년도 전교임원선거 결과",
  school: "신대초등학교",
  classCount: 12,
  positions: [
    { name: "6학년 회장", candidates: ["지승아", "최유하", "조승윤", "임현서", "송시완", "조하린", "차윤성", "기권"] },
    { name: "6학년 부회장", candidates: ["석조흔", "손지원", "조율희", "허시준", "기권"] },
    { name: "5학년 부회장", candidates: ["정태윤", "이은서", "서지후", "양사랑", "윤시완", "신소윤", "박서우", "서연수", "김승연", "김단이", "김민찬", "문준우", "오주희", "강예찬", "안여울", "기권"] },
  ],
  password: "0000",
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const store = () => getStore({ name: "election-results", consistency: "strong" });

async function getConfig(s) {
  const c = await s.get("config", { type: "json" });
  return c || structuredClone(DEFAULT_CONFIG);
}
const publicConfig = (c) => {
  const { password, ...rest } = c;
  return rest;
};
const emptyClass = (cls) => ({ cls, photos: [null, null, null], votes: [{}, {}, {}], updatedAt: null });
async function getClass(s, cls) {
  return (await s.get(`class-${cls}`, { type: "json" })) || emptyClass(cls);
}

export default async (req) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\/?/, "").replace(/\/$/, "");
  const s = store();

  try {
    // ── 전체 현황
    if (req.method === "GET" && path === "state") {
      const cfg = await getConfig(s);
      const classes = await Promise.all(
        Array.from({ length: cfg.classCount }, (_, i) => getClass(s, i + 1))
      );
      return json({ config: publicConfig(cfg), classes });
    }

    // ── 사진 보기
    if (req.method === "GET" && path === "image") {
      const cls = parseInt(url.searchParams.get("cls"), 10);
      const slot = parseInt(url.searchParams.get("slot"), 10);
      const buf = await s.get(`img-${cls}-${slot}`, { type: "arrayBuffer" });
      if (!buf) return new Response("not found", { status: 404 });
      return new Response(buf, { headers: { "content-type": "image/jpeg", "cache-control": "no-store" } });
    }

    if (req.method !== "POST") return json({ error: "잘못된 요청입니다." }, 404);
    const body = await req.json().catch(() => ({}));
    const cfg = await getConfig(s);
    const isAdmin = body.password !== undefined && String(body.password) === String(cfg.password);
    const clsOk = (n) => Number.isInteger(n) && n >= 1 && n <= cfg.classCount;

    // ── 사진 올리기 (순서 지키기: 앞 순서 사진이 있어야 다음 사진 가능)
    if (path === "upload") {
      const cls = Number(body.cls), slot = Number(body.slot);
      if (!clsOk(cls) || !(slot >= 0 && slot < SLOTS)) return json({ error: "반 또는 순서가 잘못되었습니다." }, 400);
      const data = String(body.data || "").replace(/^data:image\/\w+;base64,/, "");
      if (!data) return json({ error: "사진이 없습니다." }, 400);
      const c = await getClass(s, cls);
      for (let i = 0; i < slot; i++) {
        if (!c.photos[i]) return json({ error: `${cfg.positions[i].name} 사진을 먼저 올려 주세요.` }, 400);
      }
      const bin = Buffer.from(data, "base64");
      if (bin.length > 4.5 * 1024 * 1024) return json({ error: "사진 용량이 너무 큽니다." }, 400);
      await s.set(`img-${cls}-${slot}`, bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength));
      c.photos[slot] = Date.now();
      c.updatedAt = Date.now();
      await s.setJSON(`class-${cls}`, c);
      return json({ ok: true, class: c });
    }

    // ── 득표수 저장
    if (path === "votes") {
      const cls = Number(body.cls);
      if (!clsOk(cls)) return json({ error: "반이 잘못되었습니다." }, 400);
      const votes = Array.isArray(body.votes) ? body.votes.slice(0, SLOTS) : [];
      const clean = Array.from({ length: SLOTS }, (_, i) => {
        const o = {};
        const v = votes[i] || {};
        for (const k of Object.keys(v)) {
          const n = v[k];
          if (n === null || n === "" || n === undefined) continue;
          const num = Math.max(0, Math.floor(Number(n)));
          if (Number.isFinite(num)) o[String(k).slice(0, 40)] = num;
        }
        return o;
      });
      const c = await getClass(s, cls);
      c.votes = clean;
      c.updatedAt = Date.now();
      await s.setJSON(`class-${cls}`, c);
      return json({ ok: true, class: c });
    }

    // ── 관리자 기능
    if (path === "login") return isAdmin ? json({ ok: true }) : json({ error: "비밀번호가 틀렸습니다." }, 401);
    if (!isAdmin) return json({ error: "관리자 비밀번호가 필요합니다." }, 401);

    if (path === "config") {
      if (typeof body.title === "string" && body.title.trim()) cfg.title = body.title.trim().slice(0, 60);
      if (Array.isArray(body.positions)) {
        cfg.positions = cfg.positions.map((p, i) => {
          const list = body.positions[i] && Array.isArray(body.positions[i].candidates) ? body.positions[i].candidates : p.candidates;
          const cands = list.map((x) => String(x).trim().slice(0, 30)).filter(Boolean);
          return { name: p.name, candidates: cands.length ? cands : p.candidates };
        });
      }
      const cc = Number(body.classCount);
      if (Number.isInteger(cc) && cc >= 1 && cc <= 20) cfg.classCount = cc;
      if (typeof body.newPassword === "string" && body.newPassword.trim()) cfg.password = body.newPassword.trim();
      await s.setJSON("config", cfg);
      return json({ ok: true, config: publicConfig(cfg) });
    }

    if (path === "clear") {
      const targets = body.cls === "all" ? Array.from({ length: 20 }, (_, i) => i + 1) : [Number(body.cls)];
      for (const cls of targets) {
        await s.delete(`class-${cls}`);
        for (let i = 0; i < SLOTS; i++) await s.delete(`img-${cls}-${i}`);
      }
      return json({ ok: true });
    }

    return json({ error: "잘못된 요청입니다." }, 404);
  } catch (e) {
    return json({ error: "서버 오류: " + (e && e.message ? e.message : e) }, 500);
  }
};

export const config = { path: "/api/*" };
