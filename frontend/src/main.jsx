import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChevronRight, X, Ticket, Info, AlertTriangle, SquareParking } from 'lucide-react';
import './style.css';

const API = import.meta.env.VITE_API_BASE_URL || `http://${window.location.hostname}:5000`;
// 이 브라우저에서 한 예약(칸·차량번호)만 저장. 주차면 상태는 항상 서버에서 받아옴
const MINE_KEY = 'smart-parking-mine-v4';

// 차량번호: 숫자 4자리 (서버와 동일한 규칙)
const PLATE_RULE = /^\d{4}$/;
const onlyDigits = v => String(v).replace(/\D/g, '').slice(0, 4);

const defaultEntrance = { barrier: 'closed', last_plate: '', match: null, authorized_space: null, entry_status: 'waiting' };

// 서버 응답 전 빈 화면용
const blankSpace = id => ({ id, occupied: false, reserved: false, plate: '', entry_status: 'NONE', entered: false, alarm: 'NONE' });
const initial = ['A1', 'A2', 'A3', 'A4', 'A5'].map(blankSpace);

// 서버 응답(GET /api/parking) → 화면에서 쓰는 형태
const clean = data => (Array.isArray(data) ? data : (data?.data || [])).map(p => ({
  id: String(p.space_id ?? p.id ?? ''),
  occupied: Boolean(p.is_occupied ?? p.occupied),
  reserved: Boolean(p.is_reserved ?? p.reserved),
  plate: String(p.car_number ?? p.plate ?? ''),
  entry_status: p.entry_status || 'NONE',
  entered: Boolean(p.entered),
  alarm: p.alarm || 'NONE'
})).filter(p => p.id);

// 서버 응답(GET /api/gate/status) → 입구 패널 형태
const cleanGate = g => ({
  barrier: String(g?.status || 'CLOSED').toLowerCase(),
  last_plate: g?.last_car_number || '',
  match: g?.match ?? null,
  authorized_space: g?.authorized_space ?? null,
  entry_status: g?.entry_status || 'waiting'
});

// 주차면 상태 (지도 색상·라벨 기준)
function status(p) {
  if (p.alarm && p.alarm !== 'NONE') return 'alarm';                 // 경고 중
  if (p.occupied && !p.reserved) return 'unreserved';                // 예약 없는 칸에 차
  if (p.reserved && p.entry_status === 'PARKING') return 'parking'; // 앱에서 '주차하기' 누름
  if (p.reserved && p.entry_status === 'PARKED') return 'parked';   // 앱에서 '주차 완료' 누름
  if (p.occupied) return 'occupied';
  if (p.reserved) return 'reserved';
  return 'available';
}
const labels = { available: '예약 가능', reserved: '예약됨', parking: '주차중', parked: '주차 완료', occupied: '차량 있음', unreserved: '미예약 주차', alarm: '경고' };
const alarmLabels = { UNAUTHORIZED: '무단 주차 경고', WRONG_SPOT: '자리 확인 필요' };
const alarmMessages = {
  UNAUTHORIZED: "예약된 자리에 '주차하기' 없이 차량이 들어왔어요.",
  WRONG_SPOT: '주차가 완료되지 않았습니다. 자리를 확인해주세요.'
};
const labelOf = p => status(p) === 'alarm' ? (alarmLabels[p.alarm] || '경고') : labels[status(p)];
const stageLabels = { RESERVED: '예약됨 · 주차 전', PARKING: '주차중', PARKED: '주차 완료' };

function gateMatchLabel(e) {
  if (e.entry_status === 'authorized') return '일치 · 입차 승인';
  if (e.entry_status === 'entered') return '일치 · 통과 완료';
  if (e.entry_status === 'denied') {
    if (e.match === false) return '미예약 차량 · 입차 거부';
    if (e.match === true) return '이미 입차한 차량';
    return '인식 불확실 · 재인식 필요';
  }
  return '확인 전';
}

// 서버 오류 메시지를 그대로 보여주기
async function failMessage(res, fallback) {
  try { const body = await res.json(); return body?.message || fallback; } catch { return fallback; }
}

function App() {
  const [spaces, setSpaces] = useState(initial);
  const [mine, setMine] = useState(() => { try { return JSON.parse(localStorage.getItem(MINE_KEY)) || null; } catch { return null; } });
  const [entrance, setEntrance] = useState(defaultEntrance);
  const [page, setPage] = useState('lot'), [connected, setConnected] = useState(false), [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState(null), [plate, setPlate] = useState(''), [busy, setBusy] = useState(false), [notice, setNotice] = useState('');

  const available = loaded ? spaces.filter(p => status(p) === 'available').length : 0;
  // 내 예약: 칸 번호뿐 아니라 차량번호까지 같아야 내 예약 (자동 해제 후 남이 같은 칸을 예약한 경우 구분)
  const mineSpace = spaces.find(p => p.id === mine?.id && p.reserved && p.plate === mine?.plate);
  const selectedSpace = spaces.find(p => p.id === selected);
  const plateValid = PLATE_RULE.test(plate);
  const alerts = spaces.filter(p => status(p) === 'alarm' || status(p) === 'unreserved');

  useEffect(() => { localStorage.setItem(MINE_KEY, JSON.stringify(mine)); }, [mine]);

  // 시간 만료·관리자 처리 등으로 예약이 끝나면 '내 예약' 정리
  useEffect(() => {
    if (!mine || mineSpace) return;
    if (!connected) return; // 서버 응답 전에는 판단하지 않음
    setMine(null);
    setNotice('예약이 종료됐어요.');
  }, [mine, mineSpace, connected]);

  // 3초마다 주차면·입구 상태 조회
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const r = await fetch(`${API}/api/parking`, { cache: 'no-store' });
        if (!r.ok) throw Error();
        const data = clean(await r.json());
        if (!data.length) throw Error();
        if (alive) { setSpaces(data); setConnected(true); setLoaded(true); }
        try {
          const gr = await fetch(`${API}/api/gate/status`, { cache: 'no-store' });
          if (gr.ok) { const g = await gr.json(); if (alive) setEntrance(cleanGate(g.data)); }
        } catch { /* 입구 상태 조회 실패 시 주차면 조회는 유지 */ }
      } catch { if (alive) setConnected(false); }
    };
    poll();
    const timer = setInterval(poll, 3000);
    return () => { alive = false; clearInterval(timer); };
  }, []);

  async function refresh() {
    const update = await fetch(`${API}/api/parking`, { cache: 'no-store' });
    if (update.ok) setSpaces(clean(await update.json()));
  }

  function chooseSpot(id) {
    if (!connected) { setNotice('서버에 연결되지 않아 예약할 수 없어요.'); return; }
    const p = spaces.find(s => s.id === id);
    if (!p) return;
    if (status(p) === 'available') { setSelected(id); setNotice(''); }
    else if (mineSpace?.id === id) setPage('ticket');
    else setNotice(`${id}은(는) 현재 예약할 수 없어요.`);
  }

  async function reserve() {
    const p = selectedSpace, n = plate;
    if (!p || status(p) !== 'available') return;
    if (!PLATE_RULE.test(n)) { setNotice('차량번호는 숫자 4자리로 입력해 주세요. (예: 1234)'); return; }
    if (mineSpace) { setNotice('기존 예약을 취소한 뒤 다시 예약해 주세요.'); return; }
    setBusy(true);
    try {
      const r = await fetch(`${API}/api/reservations`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ space_id: p.id, car_number: n })
      });
      if (!r.ok) throw Error(await failMessage(r, '예약 요청에 실패했어요.'));
      await refresh();
      setMine({ id: p.id, plate: n }); setSelected(null); setPlate(''); setPage('ticket'); setNotice('주차 예약이 완료됐어요.');
    } catch (e) { setNotice(e.message); } finally { setBusy(false); }
  }

  // 예약 취소: 입구 통과 전 + 주차 시작 전에만 / 그 뒤로는 '주차 종료'
  const canCancel = mineSpace && !mineSpace.occupied && !mineSpace.entered && mineSpace.entry_status === 'RESERVED';
  const canEnd = mineSpace && (mineSpace.entered || mineSpace.entry_status !== 'RESERVED');
  async function cancel() {
    if (!canCancel) return;
    setBusy(true);
    try {
      const r = await fetch(`${API}/api/reservations/${encodeURIComponent(mine.id)}`, { method: 'DELETE' });
      if (!r.ok) throw Error(await failMessage(r, '예약 취소에 실패했어요.'));
      await refresh();
      setMine(null); setNotice('예약이 취소됐어요.');
    } catch (e) { setNotice(e.message); } finally { setBusy(false); }
  }

  // 주차하기 / 주차 완료 / 주차 종료
  async function callAction(action, fallback) {
    const r = await fetch(`${API}/api/reservations/${encodeURIComponent(mine.id)}/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ car_number: mine.plate })
    });
    const body = await r.json().catch(() => ({}));
    await refresh();
    if (!r.ok) throw Error(body?.message || fallback);
    return body?.message;
  }

  async function startParking() {
    if (!mineSpace) return;
    setBusy(true);
    try { setNotice(await callAction('start', '주차를 시작하지 못했어요.')); }
    catch (e) { setNotice(e.message); } finally { setBusy(false); }
  }

  async function completeParking() {
    if (!mineSpace) return;
    setBusy(true);
    try { setNotice(await callAction('complete', '주차 완료 처리에 실패했어요.')); }
    catch (e) { setNotice(e.message); } finally { setBusy(false); }
  }

  async function endParking() {
    if (!canEnd) return;
    setBusy(true);
    try {
      await callAction('end', '주차 종료에 실패했어요.');
      setMine(null); setNotice('주차가 종료되었습니다. 이용해 주셔서 감사합니다.');
    } catch (e) { setNotice(e.message); } finally { setBusy(false); }
  }

  const statusText = connected ? '실시간' : loaded ? '연결 끊김' : '연결 중';
  const stage = mineSpace ? stageOf(mineSpace) : 0;

  return <div className="app">
    <header className="top">
      <div>
        <p className="top-sub">스마트 주차장</p>
        <h1 className="top-title">{page === 'lot' ? '제1주차장 A구역' : page === 'ticket' ? '내 예약' : '이용 안내'}</h1>
      </div>
      <span className={`live ${connected ? '' : 'off'}`}><i />{statusText}</span>
    </header>

    <main className="content">
      {page === 'lot' && <>
        <section className="count">
          <div>
            <span className="count-label">지금 비어 있는 자리</span>
            <strong className="count-num">{loaded ? available : '-'}<small>/{spaces.length}</small></strong>
          </div>
          <p className="count-note">자리를 눌러 바로 예약할 수 있어요</p>
        </section>

        {!connected && <div className="banner warn"><AlertTriangle size={17} /><span>{loaded ? '서버 연결이 끊겼어요. 다시 연결되면 자동으로 갱신돼요.' : '서버에 연결하는 중이에요. Flask 서버(app.py)가 켜져 있는지 확인하세요.'}</span></div>}
        {alerts.length > 0 && <div className="banner danger"><AlertTriangle size={17} /><span>{alerts.map(p => `${p.id} ${labelOf(p)}`).join(' · ')}</span></div>}

        <section className="lot" aria-label="A구역 주차면 배치도">
          <div className="lot-row">
            {spaces.map(p => <Stall key={p.id} p={p} known={loaded} mine={mineSpace?.id === p.id} onClick={() => chooseSpot(p.id)} />)}
          </div>
          <div className="lane"><span>통로</span></div>
          <div className="gate-row">
            <span className={`gate ${entrance.barrier === 'open' ? 'open' : ''}`}>입구 차단봉 · {entrance.barrier === 'open' ? '열림' : '닫힘'}</span>
          </div>
        </section>

        <ul className="legend">
          <li><i className="k-available" />빈자리</li>
          <li><i className="k-reserved" />예약됨</li>
          <li><i className="k-parking" />주차중</li>
          <li><i className="k-occupied" />주차 완료</li>
          <li><i className="k-alarm" />경고</li>
        </ul>

        <section className="list">
          {spaces.map(p => <button key={p.id} className="list-row" onClick={() => chooseSpot(p.id)}>
            <b>{p.id}</b>
            <span className={`tag t-${loaded ? status(p) : 'unknown'}`}>{loaded ? labelOf(p) : '확인 중'}</span>
            {mineSpace?.id === p.id && <span className="mine-chip">내 자리</span>}
            <ChevronRight size={16} className="chev" />
          </button>)}
        </section>
      </>}

      {page === 'ticket' && <>
        {mineSpace ? <>
          <section className="ticket">
            <div className="ticket-top">
              <div>
                <span className="muted">제1주차장 · A구역</span>
                <div className="ticket-spot">{mine.id}</div>
              </div>
              <div className="plate">{mine.plate}</div>
            </div>
            <Steps stage={stage} />
            {mineSpace.alarm !== 'NONE' && <div className="banner danger"><AlertTriangle size={17} /><span>{alarmMessages[mineSpace.alarm] || '경고'}</span></div>}

            {mineSpace.entry_status === 'RESERVED' && <>
              <button className="btn primary" disabled={busy || mineSpace.occupied} onClick={startParking}>주차하기</button>
              <p className="hint">{mineSpace.occupied ? '자리에 이미 차량이 있어요. 자리를 확인해 주세요.' : '차를 자리에 대기 전에 눌러 주세요.'}</p>
            </>}
            {mineSpace.entry_status === 'PARKING' && <>
              <button className="btn primary" disabled={busy} onClick={completeParking}>주차 완료</button>
              <p className="hint">차를 다 댄 뒤 눌러 주세요.</p>
            </>}
            {mineSpace.entry_status === 'PARKED' && <p className="hint done">주차가 완료됐어요. 나갈 때 '주차 종료'를 눌러 주세요.</p>}

            {canCancel && <button className="btn ghost" disabled={busy} onClick={() => { if (window.confirm('예약을 취소할까요?')) cancel(); }}>{busy ? '처리 중...' : '예약 취소'}</button>}
            {canEnd && <button className="btn ghost" disabled={busy} onClick={() => { if (window.confirm('주차를 종료할까요? 예약이 끝나요.')) endParking(); }}>{busy ? '처리 중...' : '주차 종료'}</button>}
          </section>

          <section className="rows">
            <div className="row"><span>입구 통과</span><b>{mineSpace.entered ? '완료' : '아직'}</b></div>
            <div className="row"><span>내 자리 감지</span><b>{mineSpace.occupied ? '차량 있음' : '비어 있음'}</b></div>
            <div className="row"><span>입구 차단봉</span><b className={entrance.barrier === 'open' ? 'ok' : ''}>{entrance.barrier === 'open' ? '열림' : '닫힘'}</b></div>
            <div className="row"><span>최근 인식 번호</span><b>{entrance.last_plate || '-'}</b></div>
            <div className="row"><span>번호 대조</span><b>{gateMatchLabel(entrance)}</b></div>
          </section>

        </> : <section className="empty">
          <p className="empty-title">예약한 자리가 없어요</p>
          <p className="muted">주차장 화면에서 빈자리를 눌러 예약하세요.</p>
          <button className="btn primary" onClick={() => setPage('lot')}>빈자리 보러 가기</button>
        </section>}
      </>}

      {page === 'help' && <>
        <ol className="howto">
          <li><b>자리 예약</b><span>빈자리를 누르고 차량번호 숫자 4자리를 입력해요. 30분 안에 입차하지 않으면 자동 취소돼요.</span></li>
          <li><b>입구 통과</b><span>차단봉 앞에 서면 센서와 카메라가 번호를 확인하고, 예약 차량이면 차단봉이 열려요.</span></li>
          <li><b>주차하기 → 주차 완료</b><span>차를 대기 전에 '주차하기', 다 댄 뒤 '주차 완료'를 눌러요.</span></li>
          <li><b>주차 종료</b><span>나갈 때 '주차 종료'를 눌러야 예약이 끝나요.</span></li>
        </ol>
        <section className="rows">
          <div className="row"><span>B·C·D구역</span><b>예약 미지원</b></div>
          <div className="row"><span>차량번호 형식</span><b>숫자 4자리</b></div>
        </section>
      </>}
    </main>

    {page === 'lot' && mineSpace && <button className="mybar" onClick={() => setPage('ticket')}>
      <span className="mybar-spot">{mine.id}</span>
      <span className="mybar-text"><b>내 예약 · {mine.plate}</b><small>{stageLabels[mineSpace.entry_status] || '예약됨'}</small></span>
      <ChevronRight size={18} />
    </button>}

    <nav className="tabs">
      <button className={page === 'lot' ? 'on' : ''} onClick={() => setPage('lot')}><SquareParking size={21} /><span>주차장</span></button>
      <button className={page === 'ticket' ? 'on' : ''} onClick={() => setPage('ticket')}><Ticket size={21} /><span>내 예약</span></button>
      <button className={page === 'help' ? 'on' : ''} onClick={() => setPage('help')}><Info size={21} /><span>안내</span></button>
    </nav>

    {notice && <div className={`toast ${page === 'lot' && mineSpace ? 'raised' : ''}`} role="status"><span>{notice}</span><button aria-label="닫기" onClick={() => setNotice('')}><X size={16} /></button></div>}

    {selectedSpace && <div className="dim" onClick={() => setSelected(null)}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label="주차 예약" onClick={e => e.stopPropagation()}>
        <div className="sheet-head">
          <h2><span className="sheet-spot">{selected}</span> 자리 예약</h2>
          <button aria-label="닫기" onClick={() => setSelected(null)}><X size={20} /></button>
        </div>
        <label htmlFor="plate">차량번호</label>
        <input id="plate" className="plate-input" autoFocus autoComplete="off" inputMode="numeric" pattern="[0-9]*" placeholder="0000"
          value={plate} onChange={e => setPlate(onlyDigits(e.target.value))} onKeyDown={e => { if (e.key === 'Enter' && plateValid) reserve(); }} />
        <p className="hint">{plate && !plateValid ? '숫자 4자리를 모두 입력해 주세요.' : '차량 지붕에 붙인 번호와 같은 숫자 4자리'}</p>
        <button className="btn primary" disabled={busy || !plateValid} onClick={reserve}>{busy ? '예약 중...' : '예약하기'}</button>
      </div>
    </div>}
  </div>;
}

// 주차 진행 단계: 0 예약 / 1 입구 통과 / 2 주차중 / 4 주차 완료(전부 완료)
function stageOf(p) {
  if (p.entry_status === 'PARKED') return 4; // 마지막 단계까지 완료
  if (p.entry_status === 'PARKING') return 2;
  if (p.entered) return 1;
  return 0;
}

function Steps({ stage }) {
  const names = ['예약', '입구 통과', '주차중', '주차 완료'];
  return <ol className="steps">
    {names.map((n, i) => <li key={n} className={i < stage ? 'done' : i === stage ? 'now' : ''}><i />{n}</li>)}
  </ol>;
}

function Stall({ p, known, mine, onClick }) {
  const st = known ? status(p) : 'unknown';  // 서버 응답 전에는 상태를 모름
  const hasCar = p.occupied;
  return <button className={`stall s-${st} ${mine ? 'mine' : ''}`} onClick={onClick} aria-label={`${p.id} ${known ? labelOf(p) : '확인 중'}`}>
    <span className="stall-id">{p.id}</span>
    {hasCar ? <span className="car" aria-hidden="true" /> : <span className="stall-empty">{st === 'available' ? 'P' : ''}</span>}
    <span className="stall-state">{!known ? '확인 중' : mine ? '내 자리' : st === 'available' ? '빈자리' : labelOf(p)}</span>
  </button>;
}

createRoot(document.getElementById('root')).render(<App />);
