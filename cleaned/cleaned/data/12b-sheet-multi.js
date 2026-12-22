/* ┌──────────────────────────────────────────────────────────────
   │ STON 12b — 여러 반기 시트 연동  (data/12b-sheet-multi.js)   2026-12 추가
   │ 26년(하) 탭 하나만 읽던 연동을 "반기 탭 여러 개"로 넓힌다.
   │ · 시트 파일에 "27년(상)" 같은 탭이 생기면 Apps Script 가 sheets[] 로 함께 보낸다
   │ · 여기 함수들은 그 묶음을 반기별로 풀어 주기만 한다 — 짝짓기·반영 규칙은 12·18 그대로
   │ · sheets[] 가 없으면(옛 Apps Script) 예전과 똑같이 26년 하반기 하나로 돈다
   │ ※ 12-sheet-sync.js 다음, 13-server-sync.js 앞에 불러옵니다. 순서를 바꾸면 안 됩니다.
   │
   │ ★ 지켜야 할 원칙 — 처음 연동한 반기(26년 하반기, legacy)는 옛 버전 앱과 "같은 값"을 내야 한다.
   │   기기마다 앱 버전이 다를 수 있다(새로고침 전까지 옛 버전이 돈다). 같은 시트 응답에서 두 버전이
   │   서로 다른 값을 내면, 5분마다 서로의 값을 덮어쓰며 끝없이 다시 저장한다.
   │   그래서 새 규칙(같은 학교 두 줄 가르기, 납품 칸 새 판정 등)은 새 반기 탭에만 쓴다.
   └────────────────────────────────────────────────────────────── */

/* 반기를 앞뒤로 견줄 수 있는 글자 — "2027" + "상반기" → "20271" */
const sheetHalfKey = (year, half) => String(year) + (half === "상반기" ? "1" : "2");

/* 화면에 쓰는 이름 — "27년(상)" */
const sheetHalfName = (year, half) => `${String(year).slice(2)}년(${half === "상반기" ? "상" : "하"})`;
const sheetIsDate = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ""));

/* 시트 한 줄을 "같은 계약인지" 견주는 글자 — 지역·학교·종류·계약일·착수일·완수일.
   날짜가 하나도 없으면 견줄 수 없으니 빈 글자 */
const sheetRowSig = r => !r || !(sheetIsDate(r.contract) || sheetIsDate(r.start) || sheetIsDate(r.end)) ? "" : [String(r.region || "").trim(), normName(r.school), String(r.kind || "").trim(), r.contract || "", r.start || "", r.end || ""].join("|");

/* 새 반기 탭에서 "아직 안 고친 줄"인지 — 이런 줄은 앱 현장과 짝짓지도, 새로 만들지도 않는다.
   26년(하) 탭을 복제해 27년(상)을 만드는 동안 현장이 통째로 중복 생성되거나,
   미리 만들어 둔 27년 현장이 작년 날짜로 덮이는 사고를 막는다.
   · 처음 연동한 반기(26년 하반기)는 예전 동작 그대로 — 거르지 않는다 */
function sheetRowStale(ctx, r) {
  return !!(ctx && !ctx.legacy && r && ctx.staleSet && ctx.staleSet.has(String(r.row)));
}

/* 받은 시트 묶음 → 반기별 목록
   [{ year, half, name, tag, sites, rows, flow, flowDup, legacy, error, flowName, staleRows, staleSet, hold }]
   · name     : 시트 탭 이름 그대로 (화면 표시용)
   · tag      : 반기 표시 "27년(상)" — 탭 이름의 띄어쓰기가 달라도 같은 값 (현장의 sheetTab 에 적는 값)
   · legacy   : 처음 연동한 반기(26년 하반기) — 내용은 최상위 sites·flow 를 쓴다
   · rows     : 짝짓기·자동 생성에 쓰는 줄 (sites 에서 "아직 안 고친 줄"을 뺀 것. legacy 는 sites 그대로)
   · error    : 그 탭을 못 읽은 사유(열 배치가 다름 등) — 있으면 그 반기는 건드리지 않는다
   · hold     : 탭의 절반 넘게가 아직 안 고친 줄 → 준비 중인 탭으로 보고 그 반기를 건드리지 않는다
   "아직 안 고친 줄" 두 가지:
   ① 날짜(완수·조사·착수) 가운데 가장 늦은 것이 그 반기 시작(1월 1일 / 7월 1일)보다 앞인 줄
      (날짜가 하나도 없는 줄은 새 줄로 본다)
   ② 앞선 반기 탭에 똑같은 계약(지역·학교·종류·계약일·착수일·완수일)이 있는 줄
      — 완수일이 해를 넘기는 현장(성능평가 등)이 복제된 탭에 그대로 남은 경우 */
function sheetContexts(j) {
  const legacy = {
    year: SHEET_YEAR,
    half: SHEET_HALF,
    name: sheetHalfName(SHEET_YEAR, SHEET_HALF),
    tag: sheetHalfName(SHEET_YEAR, SHEET_HALF),
    sites: j && Array.isArray(j.sites) ? j.sites : [],
    flow: j && j.flow || {},
    flowDup: [], /* legacy 는 쓰지 않는다 (위 ★ 원칙) */
    legacy: true,
    error: null,
    flowName: "워크플로우",
    staleRows: 0,
    staleSet: null,
    hold: false
  };
  legacy.rows = legacy.sites;
  const list = j && Array.isArray(j.sheets) ? j.sheets : null;
  if (!list || !list.length) return [legacy];
  /* 새 반기 탭은 관련 파일이 모두 새 버전일 때만 다룬다.
     통신이 불안한 기기에서는 새 파일과 캐시에 남은 옛 파일이 섞여 열릴 수 있다. 옛 12-sheet-sync.js·01-config.js 는
     새 탭용 인자(No. 로 이어도 되는지, 탭의 연도)를 모르므로, 그 상태로 새 탭을 다루면 값이 틀리게 들어간다.
     하나라도 옛 것이면 예전처럼 26년(하)만 돈다 — 다음에 제대로 열릴 때 새 탭이 붙는다. (인자 개수로 새 버전인지 가린다) */
  const ready = typeof matchSheetRow === "function" && matchSheetRow.length >= 5 && typeof siteFromSheetRow === "function" && siteFromSheetRow.length >= 5 && typeof parseDelivery === "function" && parseDelivery.length >= 3;
  if (!ready) return [legacy];
  const base = sheetHalfKey(SHEET_YEAR, SHEET_HALF);
  const extra = [],
    seen = new Set([base]);
  list.forEach(s => {
    if (!s || s.legacy) return;
    const year = String(s.year || ""),
      half = String(s.half || "");
    if (!/^\d{4}$/.test(year) || half !== "상반기" && half !== "하반기") return;
    const k = sheetHalfKey(year, half);
    /* 처음 연동한 반기보다 앞선 탭(예: 보관용 "26년(상)")은 읽지 않는다 — 옛 자료를 시트 값으로 덮어쓰면 안 된다 */
    if (k <= base || seen.has(k)) return;
    seen.add(k);
    extra.push({
      year,
      half,
      name: s.name || sheetHalfName(year, half),
      tag: sheetHalfName(year, half),
      sites: Array.isArray(s.sites) ? s.sites : [],
      rows: [],
      flow: s.flow || {},
      flowDup: Array.isArray(s.flowDup) ? s.flowDup : [],
      legacy: false,
      error: s.error || null,
      flowName: s.flowName || null,
      staleRows: 0,
      staleSet: new Set(),
      hold: false
    });
  });
  extra.sort((a, b) => sheetHalfKey(a.year, a.half) < sheetHalfKey(b.year, b.half) ? -1 : 1);
  /* 앞선 탭들의 계약 목록 — 뒤 탭에 똑같은 줄이 있으면 복제본으로 본다 */
  const earlier = new Set();
  legacy.sites.forEach(r => {
    const g = sheetRowSig(r);
    if (g) earlier.add(g);
  });
  extra.forEach(ctx => {
    const from = `${ctx.year}-${ctx.half === "상반기" ? "01" : "07"}-01`;
    let dated = 0;
    ctx.sites.forEach(r => {
      const ds = [r.end, r.field, r.start].filter(sheetIsDate).map(String).sort();
      if (ds.length) dated++;
      const old = ds.length > 0 && ds[ds.length - 1] < from; /* ① */
      const sig = sheetRowSig(r);
      const copy = !!sig && earlier.has(sig); /* ② */
      if (old || copy) ctx.staleSet.add(String(r.row));
    });
    ctx.staleRows = ctx.staleSet.size;
    ctx.hold = ctx.staleRows >= 10 && ctx.staleRows * 2 > Math.max(dated, 1);
    ctx.rows = ctx.sites.filter(r => !ctx.staleSet.has(String(r.row)));
    ctx.sites.forEach(r => {
      const g = sheetRowSig(r);
      if (g) earlier.add(g);
    });
  });
  return [legacy, ...extra];
}

/* 그 현장 행(r)의 워크플로우 줄 → { row, steps } 또는 없음.
   · 처음 연동한 반기(legacy)는 예전 그대로 "지역|학교명" 한 줄 (같은 이름이 두 줄이면 뒤 줄) — 위 ★ 원칙
   · 새 반기 탭은 같은 지역+학교명이 두 줄(정기점검 + 성능평가 등)이면 No. → 점검종류 순으로 가른다 */
function sheetFlowOf(ctx, r) {
  if (!ctx || !r) return undefined;
  const key = `${r.region}|${r.school}`;
  if (!ctx.legacy) {
    const dups = (ctx.flowDup || []).filter(d => d && d.key === key);
    if (dups.length) {
      const no = String(r.no || "").trim();
      let hit = no ? dups.filter(d => String(d.no || "").trim() === no) : [];
      if (hit.length !== 1) {
        const kind = String(r.kind || "").trim();
        const byKind = dups.filter(d => String(d.kind || "").trim() === kind);
        if (byKind.length === 1) hit = byKind;
      }
      if (hit.length === 1) return hit[0];
    }
  }
  return (ctx.flow || {})[key];
}

/* 새 반기 탭에서는 No. 가 1번부터 다시 매겨진다. 그래서 "No. 가 같으면 같은 현장"이라는 추정은
   그 현장의 No. 가 바로 그 탭에서 온 것일 때만 맞다 (다른 반기에서 복사해 온 현장은 옛 No. 를 들고 있다).
   앱은 새 반기 탭과 이어진 현장에 sheetTab("27년(상)")을 적어 두고, 이 값이 같을 때만 No. 로 잇는다.
   처음 연동한 반기(legacy)는 예전 그대로 — 언제나 허용 */
const sheetNoTrusted = (ctx, site) => !!(ctx && (ctx.legacy || site && site.sheetTab === ctx.tag));

/* 시트에서 바뀐 것 찾기를 반기 탭마다 돌린다.
   diffOne = 18-app.js 의 diffSheet (한 탭의 before/after 를 견주는 함수) */
function sheetDiffAll(before, after, diffOne) {
  if (!before) return [];
  const prev = sheetContexts(before),
    now = sheetContexts(after);
  let out = [];
  now.forEach(c => {
    const p = prev.find(x => x.year === c.year && x.half === c.half);
    /* 처음 보이는 반기 탭, 못 읽은 탭, 아직 준비 중인 탭(hold)은 줄마다 알리지 않는다
       ("새로 추가"·"사라짐"이 수백 건 뜨는 것 방지). 견주는 줄은 연동에 쓰는 줄(rows)만 */
    if (!p || p.error || c.error || p.hold || c.hold) return;
    const ch = diffOne({
      sites: p.rows
    }, {
      sites: c.rows
    });
    out = out.concat(c.legacy ? ch : ch.map(x => ({
      ...x,
      school: `[${c.name}] ${x.school}`
    })));
  });
  return out;
}
