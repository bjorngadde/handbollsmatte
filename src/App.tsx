import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Court2D, { type ShotResult } from './Court';
import Court3D from './three/Court3D';
import { LEVELS, OPS, QuestionBank, type Op, type Question } from './questions';
import { addScore, clearScores, loadScores, loadSettings, saveSettings, type Score, type Settings } from './storage';
import { isMuted, setMuted, sfx, unlockAudio } from './sound';
import { clearHash, describe, linkFor, readHash, type Challenge } from './challenge';
import { KEEPERS, kitFor, type Kit } from './keepers';
import { NAME_MAX, fetchBoard, qualifies, submitScore, validName, type Board, type Entry } from './highscores';

type Screen = 'start' | 'play' | 'end';
interface Result { points: number; goals: number; shots: number; correct: number; wrong: number; bestStreak: number; rank: number; scores: Score[]; vs: Challenge | null; }

// 3D court unless ?2d is in the address or the device has no WebGL2
const use3D = (() => {
  if (new URLSearchParams(location.search).has('2d')) return false;
  try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; }
})();
const Court = use3D ? Court3D : Court2D;

const labelFor = (s: Settings) => `${s.ops.join(' ')} · ${LEVELS.find((l) => l.id === s.level)!.label} · ${s.minutes} min`;

export default function App() {
  const [screen, setScreen] = useState<Screen>('start');
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [result, setResult] = useState<Result | null>(null);
  const [scores, setScores] = useState<Score[]>(loadScores);
  const [challenge, setChallenge] = useState<Challenge | null>(readHash);
  const [vs, setVs] = useState<Challenge | null>(null); // the challenge the current match is played against

  useEffect(() => {
    const onHash = () => { const c = readHash(); if (c) { setChallenge(c); setScreen('start'); } };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const start = (s: Settings) => {
    const c = challenge;
    const real = c ? { ...s, ops: c.ops, level: c.level, minutes: c.minutes } : s;
    unlockAudio(); saveSettings({ ...s, ...(c ? {} : real) }); setSettings(real); setVs(c); setScreen('play'); sfx.whistle();
  };
  const end = (r: Omit<Result, 'rank' | 'scores' | 'vs'>) => {
    const score: Score = { name: settings.name.trim() || 'Spelare', points: r.points, goals: r.goals, label: labelFor(settings), date: new Date().toLocaleDateString('sv-SE') };
    const { list, rank } = addScore(score);
    setScores(list);
    setResult({ ...r, rank, scores: list, vs });
    setScreen('end');
  };
  const dropChallenge = () => { clearHash(); setChallenge(null); setSettings(loadSettings()); };
  const rename = (name: string) => { setSettings((p) => ({ ...p, name })); saveSettings({ ...loadSettings(), name }); };

  if (screen === 'play') return <Game settings={settings} vs={vs} onEnd={end} onQuit={() => setScreen('start')} />;
  if (screen === 'end' && result) return <End result={result} settings={settings} onRename={rename} onAgain={() => start(settings)} onMenu={() => setScreen('start')} />;
  return <Start key={challenge ? 'c' : 'n'} initial={settings} challenge={challenge} scores={scores} onStart={start} onDropChallenge={dropChallenge} onClear={() => { clearScores(); setScores([]); }} />;
}

/* ---------------- Start ---------------- */
function Start({ initial, challenge, scores, onStart, onDropChallenge, onClear }: { initial: Settings; challenge: Challenge | null; scores: Score[]; onStart: (s: Settings) => void; onDropChallenge: () => void; onClear: () => void }) {
  const [s, setS] = useState<Settings>(initial);
  const [muted, setM] = useState(isMuted());
  const toggleOp = (op: Op) => setS((p) => ({ ...p, ops: p.ops.includes(op) ? p.ops.filter((o) => o !== op) : [...p.ops, op] }));
  const ok = s.ops.length > 0;
  return (
    <main className="start">
      <header className="hero">
        <BallIcon />
        <h1>Handbolls&shy;matte</h1>
        <p>Räkna rätt, få bollen och skjut den i mål innan matchklockan tar slut.</p>
      </header>

      {challenge && (
        <section className="challenge">
          <p className="ch-who"><b>{challenge.name}</b> utmanar dig!</p>
          <p className="ch-target">Slå <b>{challenge.points}</b> poäng</p>
          <p className="ch-rules">{describe(challenge)}</p>
        </section>
      )}

      <form className="card" onSubmit={(e) => { e.preventDefault(); if (ok || challenge) onStart({ ...s, ops: OPS.map((o) => o.op).filter((o) => s.ops.includes(o)) }); }}>
        <label className="field">
          <span>Spelare</span>
          <input id="name" value={s.name} maxLength={16} placeholder="Skriv ditt namn" autoComplete="off" onChange={(e) => setS({ ...s, name: e.target.value })} />
        </label>

        <fieldset>
          <legend>Målvakt</legend>
          <div className="seg keepers">
            {KEEPERS.map((k) => {
              const on = (s.keeper ?? 'klassisk') === k.id;
              return (
                <button type="button" key={k.id} className={`chip keeper ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => setS({ ...s, keeper: k.id })}>
                  <KeeperIcon kit={k.kit} /><span>{k.name}</span>
                </button>
              );
            })}
          </div>
        </fieldset>

        {challenge ? (
          <p className="locked">Räknesätt, nivå och matchlängd är samma som för {challenge.name}, så att det blir rättvist.
            <button type="button" className="link" onClick={onDropChallenge}>Spela utan utmaning</button></p>
        ) : (<>
        <fieldset>
          <legend>Räknesätt</legend>
          <div className="ops">
            {OPS.map((o) => (
              <button type="button" key={o.op} className={`chip op ${s.ops.includes(o.op) ? 'on' : ''}`} aria-pressed={s.ops.includes(o.op)} onClick={() => toggleOp(o.op)}>
                <b>{o.op === '-' ? '−' : o.op}</b><span>{o.label}</span>
              </button>
            ))}
          </div>
          {!ok && !challenge && <p className="warn">Välj minst ett räknesätt.</p>}
        </fieldset>

        <fieldset>
          <legend>Nivå</legend>
          <div className="seg">
            {LEVELS.map((l) => (
              <button type="button" key={l.id} className={`chip ${s.level === l.id ? 'on' : ''}`} aria-pressed={s.level === l.id} onClick={() => setS({ ...s, level: l.id })}>{l.label}</button>
            ))}
          </div>
          <p className="hint">{LEVELS.find((l) => l.id === s.level)!.hint}</p>
        </fieldset>

        <fieldset>
          <legend>Matchlängd</legend>
          <div className="seg">
            {[1, 2, 3].map((m) => (
              <button type="button" key={m} className={`chip ${s.minutes === m ? 'on' : ''}`} aria-pressed={s.minutes === m} onClick={() => setS({ ...s, minutes: m })}>{m} min</button>
            ))}
          </div>
        </fieldset>
        </>)}

        <button className="go" type="submit" disabled={!ok && !challenge}>{challenge ? 'Anta utmaningen!' : 'Avkast!'}</button>
        <button type="button" className="link" onClick={() => { setMuted(!muted); setM(!muted); }}>{muted ? 'Ljud av – slå på' : 'Ljud på – stäng av'}</button>
      </form>

      <GlobalList board={challenge ? { level: challenge.level, minutes: challenge.minutes } : { level: s.level, minutes: s.minutes }} />

      <section className="card scores">
        <h2>På den här enheten</h2>
        {scores.length === 0 ? <p className="hint">Inga matcher spelade än. Bli först på listan!</p> : (
          <>
            <ol>{scores.slice(0, 5).map((sc, i) => (
              <li key={i}><span className="pos">{i + 1}</span><span className="who">{sc.name}<small>{sc.label}</small></span><span className="pts">{sc.points}</span></li>
            ))}</ol>
            <button type="button" className="link" onClick={onClear}>Rensa topplistan</button>
          </>
        )}
      </section>
      <p className="foot">Tips: varje rätt svar i rad bygger upp en bonus (×2, ×3). Mål nära stolparna ger extrapoäng.</p>
    </main>
  );
}

/* ---------------- Game ---------------- */
type Phase = 'question' | 'shoot' | 'feedback';

function Game({ settings, vs, onEnd, onQuit }: { settings: Settings; vs: Challenge | null; onEnd: (r: Omit<Result, 'rank' | 'scores' | 'vs'>) => void; onQuit: () => void }) {
  const bank = useMemo(() => new QuestionBank(settings.ops, settings.level), [settings]);
  const [q, setQ] = useState<Question>(() => bank.next());
  const [input, setInput] = useState('');
  const [phase, setPhase] = useState<Phase>('question');
  const [time, setTime] = useState(settings.minutes * 60);
  const [shake, setShake] = useState(0);
  const [activity, setActivity] = useState(0);
  const [pop, setPop] = useState<{ text: string; id: number } | null>(null);
  const stats = useRef({ points: 0, goals: 0, shots: 0, correct: 0, wrong: 0, streak: 0, bestStreak: 0 });
  const [, force] = useState(0);
  const timeUp = time <= 0;
  const ended = useRef(false);
  const shownAt = useRef(0);

  const combo = Math.min(3, 1 + Math.floor(stats.current.streak / 3));

  const finish = useCallback(() => {
    if (ended.current) return;
    ended.current = true;
    sfx.whistle();
    const { points, goals, shots, correct, wrong, bestStreak } = stats.current;
    setTimeout(() => onEnd({ points, goals, shots, correct, wrong, bestStreak }), 300);
  }, [onEnd]);

  // timeout (pause)
  const [paused, setPaused] = useState(false);
  const pause = useCallback(() => { if (!ended.current) { setPaused(true); sfx.whistle(); } }, []);
  const resume = useCallback(() => { setPaused(false); setActivity((n) => n + 1); }, []);
  useEffect(() => {
    const onVis = () => { if (document.hidden) setPaused(true); };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // match clock (paused while the wrong-answer card is shown or during a timeout)
  useEffect(() => {
    if (phase === 'feedback' || timeUp || paused) return;
    const id = setInterval(() => setTime((t) => Math.max(0, t - 1)), 1000);
    return () => clearInterval(id);
  }, [phase, timeUp, paused]);

  useEffect(() => { if (timeUp && phase === 'question') finish(); }, [timeUp, phase, finish]);

  const nextQuestion = useCallback(() => { setQ(bank.next()); setInput(''); setPhase('question'); }, [bank]);

  const submit = useCallback(() => {
    if (phase !== 'question' || input === '') return;
    const s = stats.current;
    if (Number(input) === q.answer) {
      s.correct++; s.streak++; s.bestStreak = Math.max(s.bestStreak, s.streak);
      sfx.correct();
      setPhase('shoot');
    } else {
      s.wrong++; s.streak = 0;
      bank.missed(q);
      sfx.wrong();
      setShake((n) => n + 1);
      shownAt.current = Date.now();
      setPhase('feedback');
    }
    force((n) => n + 1);
  }, [phase, input, q, bank]);

  const press = useCallback((k: string) => {
    if (phase !== 'question' || paused) return;
    setActivity((n) => n + 1);
    if (k === 'del') setInput((v) => v.slice(0, -1));
    else if (k === 'ok') submit();
    else setInput((v) => (v.length >= 4 ? v : v === '0' ? k : v + k));
  }, [phase, submit, paused]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'p') { if (paused) resume(); else pause(); return; }
      if (paused) { if (e.key === 'Enter') { e.preventDefault(); resume(); } return; }
      if (/^[0-9]$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') press('del');
      else if (e.key === 'Enter') {
        e.preventDefault();
        if (e.repeat) return;
        if (phase === 'feedback') { if (Date.now() - shownAt.current > 500) nextQuestion(); }
        else press('ok');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [press, phase, nextQuestion, paused, pause, resume]);

  const onResult = useCallback((r: ShotResult) => {
    const s = stats.current;
    s.shots++;
    if (r === 'goal' || r === 'corner') {
      const c = Math.min(3, 1 + Math.floor(s.streak / 3));
      const pts = (10 + (r === 'corner' ? 5 : 0)) * c;
      s.goals++; s.points += pts;
      setPop({ text: `+${pts}`, id: Date.now() });
    }
    force((n) => n + 1);
    if (time <= 0) finish(); else nextQuestion();
  }, [finish, nextQuestion, time]);

  const mm = Math.floor(time / 60), ss = String(time % 60).padStart(2, '0');
  const st = stats.current;

  return (
    <div className="game">
      <header className="board">
        <button className="quit" aria-label="Timeout (paus)" onClick={pause}>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1.5" fill="currentColor" /><rect x="14" y="5" width="4" height="14" rx="1.5" fill="currentColor" /></svg>
        </button>
        <div className={`clock ${time <= 10 ? 'low' : ''}`}><small>Tid</small>{mm}:{ss}</div>
        <div className="pts"><small>Poäng</small>{st.points}{pop && <span key={pop.id} className="plus">{pop.text}</span>}</div>
        <div className="goals"><small>Mål</small>{st.goals}</div>
        <div className={`combo c${combo}`}><small>Bonus</small>×{combo}</div>
      </header>

      {paused && (
        <div className="timeout" role="dialog" aria-modal="true" aria-label="Timeout">
          <div className="tcard" aria-hidden="true">T</div>
          <h2>Timeout!</h2>
          <p>Matchklockan står still. Ta ett andetag.</p>
          <button className="go" onClick={resume}>Fortsätt matchen</button>
          <button className="link light" onClick={onQuit}>Avsluta match</button>
        </div>
      )}

      <div className="courtwrap">
        <Court armed={phase === 'shoot'} level={settings.level} goals={st.goals} taunt={st.wrong} thinking={phase === 'question' && !paused} activity={activity} paused={paused} kit={kitFor(settings.keeper)} onResult={onResult} />
        {timeUp && phase === 'shoot' && <div className="lastshot">Sista skottet!</div>}
        {vs && <div className={`vs ${st.points > vs.points ? 'ahead' : ''}`}>{st.points > vs.points ? `Du leder över ${vs.name}!` : `Slå ${vs.name}: ${vs.points}`}</div>}
      </div>

      {phase === 'shoot' ? (
        <section className="panel slim"><p><b>Rätt!</b> {fmt(q)} = {q.answer}. Svep bollen mot målet!</p></section>
      ) : phase === 'feedback' ? (
        <section className="panel feedback" key={shake}>
          <p className="no">Inte riktigt – du svarade {input}</p>
          <p className="eq">{fmt(q)} = <b>{q.answer}</b></p>
          <Explain q={q} />
          <button className="go" onClick={() => { if (Date.now() - shownAt.current > 600) nextQuestion(); }}>Nästa tal</button>
        </section>
      ) : (
        <section className="panel">
          <div className="question" aria-live="polite">
            <span className="eq">{fmt(q)} =</span>
            <span className={`answer ${input ? '' : 'empty'}`}>{input || '?'}</span>
          </div>
          <div className="pad">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'del', '0', 'ok'].map((k) => (
              <button key={k} className={`key k-${k}`} onClick={() => press(k)} disabled={k === 'ok' && !input} aria-label={k === 'del' ? 'Radera' : k === 'ok' ? 'Svara' : k}>
                {k === 'del' ? '⌫' : k === 'ok' ? 'OK' : k}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

const fmt = (q: Question) => `${q.a} ${q.op === '-' ? '−' : q.op} ${q.b}`;

function Explain({ q }: { q: Question }) {
  if (q.op === '×' || q.op === '÷') {
    const rows = q.op === '×' ? q.a : q.answer, cols = q.b;
    const text = q.op === '×' ? `${rows} rader med ${cols} i varje = ${q.answer}` : `${q.a} delat i grupper om ${cols} blir ${rows} grupper`;
    if (rows * cols > 144) return <p className="tip">{text}</p>;
    const size = Math.max(5, Math.min(14, Math.floor(150 / Math.max(rows, cols))));
    return (
      <div className="dots-wrap">
        <div className="dots" style={{ gridTemplateColumns: `repeat(${cols}, ${size}px)`, gap: Math.max(2, size / 3) }}>
          {Array.from({ length: rows * cols }, (_, i) => <i key={i} style={{ width: size, height: size }} />)}
        </div>
        <p className="tip">{text}</p>
      </div>
    );
  }
  if (q.b >= 10 && q.b % 10 !== 0) {
    const tens = q.b - (q.b % 10), ones = q.b % 10, sign = q.op === '+' ? '+' : '−';
    const mid = q.op === '+' ? q.a + tens : q.a - tens;
    return <p className="tip">Dela upp: {q.a} {sign} {tens} = {mid}, sedan {mid} {sign} {ones} = {q.answer}</p>;
  }
  return <p className="tip">Räkna i lugn och ro – du får ett nytt försök snart!</p>;
}

/* ---------------- End ---------------- */
function End({ result, settings, onRename, onAgain, onMenu }: { result: Result; settings: Settings; onRename: (n: string) => void; onAgain: () => void; onMenu: () => void }) {
  const acc = result.shots ? Math.round((result.goals / result.shots) * 100) : 0;
  const total = result.correct + result.wrong;
  const vs = result.vs;
  const [sharing, setSharing] = useState(!!vs);
  const duel = vs ? (result.points > vs.points ? 'win' : result.points < vs.points ? 'loss' : 'draw') : null;
  return (
    <main className="start end">
      <header className="hero">
        <p className="whistle">Slutsignal!</p>
        <h1 className="big">{result.points}<small>poäng</small></h1>
        {vs && (
          <p className={`duel ${duel}`}>
            {duel === 'win' ? `Du slog ${vs.name}! ${result.points} mot ${vs.points}` : duel === 'loss' ? `${vs.name} vann den här gången: ${vs.points} mot ${result.points}` : `Oavgjort mot ${vs.name}!`}
          </p>
        )}
        {!vs && result.rank === 0 && result.scores.length > 1 && <p className="record">Nytt rekord på den här enheten!</p>}
        {!vs && result.rank > 0 && <p className="record soft">Plats {result.rank + 1} på den här enheten</p>}
      </header>

      <GlobalSubmit result={result} settings={settings} onRename={onRename} />

      {sharing ? <ShareCard result={result} settings={settings} onRename={onRename} /> : (
        <button className="go alt" onClick={() => setSharing(true)}>Utmana någon</button>
      )}

      <section className="card stats">
        <div><b>{result.goals}</b><span>mål</span></div>
        <div><b>{result.correct}/{total}</b><span>rätt svar</span></div>
        <div><b>{acc}%</b><span>träffsäkerhet</span></div>
        <div><b>{result.bestStreak}</b><span>längsta svit</span></div>
      </section>
      <section className="card scores">
        <h2>På den här enheten</h2>
        <ol>{result.scores.slice(0, 5).map((sc, i) => (
          <li key={i} className={i === result.rank ? 'me' : ''}><span className="pos">{i + 1}</span><span className="who">{sc.name}<small>{sc.label}</small></span><span className="pts">{sc.points}</span></li>
        ))}</ol>
      </section>
      <button className="go" onClick={onAgain}>{vs ? 'Försök igen mot ' + vs.name : 'Spela igen'}</button>
      <button className="link light" onClick={onMenu}>Till startsidan</button>
    </main>
  );
}

function ShareCard({ result, settings, onRename }: { result: Result; settings: Settings; onRename: (n: string) => void }) {
  const [name, setName] = useState(settings.name);
  const [status, setStatus] = useState<'idle' | 'copied' | 'manual'>('idle');
  const vs = result.vs;
  const me = name.trim() || 'Någon';
  const link = linkFor({ name: me, points: result.points, ops: settings.ops, level: settings.level, minutes: settings.minutes });
  const text = vs
    ? `${me} har antagit din utmaning i Handbollsmatte och fick ${result.points} poäng mot dina ${vs.points}! Din tur: ${link}`
    : `${me} utmanar dig i Handbollsmatte! Kan du slå ${result.points} poäng (${describe(settings)})? ${link}`;
  const copy = async () => {
    if (name !== settings.name) onRename(name);
    try { await navigator.clipboard.writeText(text); setStatus('copied'); }
    catch { setStatus('manual'); }
  };
  return (
    <section className="card share">
      <h2>{vs ? `Skicka svar till ${vs.name}` : 'Utmana någon'}</h2>
      <label className="field">
        <span>Ditt namn i utmaningen</span>
        <input id="share-name" value={name} maxLength={16} placeholder="Skriv ditt namn" autoComplete="off" onChange={(e) => { setName(e.target.value); setStatus('idle'); }} />
      </label>
      <p className="preview">{text}</p>
      <button className="go" onClick={copy}>{status === 'copied' ? 'Kopierat!' : 'Kopiera utmaningen'}</button>
      {status === 'copied' && <p className="hint">Klistra in i sms, WhatsApp eller ett mejl och skicka.</p>}
      {status === 'manual' && (
        <>
          <p className="hint">Kopieringen gick inte här. Håll fingret på texten nedan och välj Kopiera.</p>
          <textarea className="manual" readOnly value={text} rows={4} onFocus={(e) => e.currentTarget.select()} />
        </>
      )}
    </section>
  );
}

/* ---------------- Global high-score list ---------------- */
const boardLabel = (b: Board) => `${LEVELS.find((l) => l.id === b.level)!.label} · ${b.minutes} min`;

function EntryRows({ entries, mark = -1, limit = 10 }: { entries: Entry[]; mark?: number; limit?: number }) {
  return (
    <ol>{entries.slice(0, limit).map((e, i) => (
      <li key={i} className={i === mark ? 'me' : ''}>
        <span className="pos">{i + 1}</span>
        <span className="who">{e.name}<small>{e.ops.replace('-', '−').split('').join(' ')} · {e.goals} mål · {e.date}</small></span>
        <span className="pts">{e.points}</span>
      </li>
    ))}</ol>
  );
}

/** Top 5 of the board for the chosen level and length; hidden where there is no server. */
function GlobalList({ board }: { board: Board }) {
  const [entries, setEntries] = useState<Entry[] | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    setEntries(undefined);
    fetchBoard(board).then((e) => { if (live) setEntries(e); });
    return () => { live = false; };
  }, [board.level, board.minutes]);
  if (entries === null) return null;
  return (
    <section className="card scores global">
      <h2>Topplista för alla</h2>
      <p className="hint">{boardLabel(board)}</p>
      {entries === undefined ? <p className="hint">Hämtar…</p>
        : entries.length === 0 ? <p className="hint">Tom än så länge – första matchen tar förstaplatsen!</p>
        : <EntryRows entries={entries} limit={5} />}
    </section>
  );
}

/** After a match: the board, and a way onto it when the score is good enough. */
function GlobalSubmit({ result, settings, onRename }: { result: Result; settings: Settings; onRename: (n: string) => void }) {
  const board: Board = { level: settings.level, minutes: settings.minutes };
  const [entries, setEntries] = useState<Entry[] | null | undefined>(undefined);
  const [name, setName] = useState(settings.name.trim().slice(0, NAME_MAX));
  const [state, setState] = useState<'idle' | 'sending' | 'done' | 'error'>('idle');
  const [rank, setRank] = useState(-1);
  useEffect(() => { fetchBoard(board).then(setEntries); }, []);
  if (entries === null) return null;
  const canEnter = entries !== undefined && state !== 'done' && qualifies(result.points, entries);
  const send = async () => {
    if (!validName(name)) return;
    setState('sending');
    if (name.trim() !== settings.name.trim()) onRename(name.trim());
    const r = await submitScore(board, { name, points: result.points, goals: result.goals, ops: settings.ops });
    if (!r) { setState('error'); return; }
    setEntries(r.entries); setRank(r.rank); setState('done');
  };
  return (
    <section className={`card scores global ${canEnter ? 'qualify' : ''}`}>
      <h2>Topplista för alla</h2>
      <p className="hint">{boardLabel(board)}</p>
      {canEnter && (
        <form className="enter" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <p className="big-news">Du tar dig in på topplistan!</p>
          <label className="field">
            <span>Namn på listan</span>
            <input id="hs-name" value={name} maxLength={NAME_MAX} placeholder="Smeknamn" autoComplete="off" onChange={(e) => { setName(e.target.value); setState('idle'); }} />
          </label>
          <p className="hint">Listan syns för alla som spelar, så använd gärna ett smeknamn.</p>
          {name.trim() !== '' && !validName(name) && <p className="warn">Bara bokstäver, siffror och mellanslag, högst {NAME_MAX} tecken.</p>}
          {state === 'error' && <p className="warn">Det gick inte att skicka. Vänta en stund och försök igen.</p>}
          <button className="go" type="submit" disabled={!validName(name) || state === 'sending'}>{state === 'sending' ? 'Skickar…' : 'Skriv in mig!'}</button>
        </form>
      )}
      {state === 'done' && rank >= 0 && <p className="big-news">Du är på plats {rank + 1}!</p>}
      {entries === undefined ? <p className="hint">Hämtar…</p>
        : entries.length === 0 ? <p className="hint">Tom än så länge.</p>
        : <EntryRows entries={entries} mark={state === 'done' ? rank : -1} />}
    </section>
  );
}

function KeeperIcon({ kit }: { kit: Kit }) {
  const id = `st-${kit.jersey.replace('#', '')}`;
  return (
    <svg className="keepericon" viewBox="0 0 40 48" aria-hidden="true">
      {kit.stripe && <defs><pattern id={id} width="6" height="10" patternUnits="userSpaceOnUse"><rect width="3" height="10" fill={kit.stripe} /></pattern></defs>}
      <g stroke={kit.sleeve} strokeWidth="5" strokeLinecap="round"><path d="M14 18 6 6M26 18l8-12" /></g>
      <g stroke={kit.shorts} strokeWidth="5.5" strokeLinecap="round"><path d="m16 34-4 12M24 34l4 12" /></g>
      <rect x="12" y="15" width="16" height="17" rx="3" fill={kit.jersey} stroke="rgba(15,42,74,.35)" />
      {kit.stripe && <rect x="12" y="15" width="16" height="17" rx="3" fill={`url(#${id})`} />}
      <rect x="12" y="30" width="16" height="5" fill={kit.shorts} />
      <circle cx="20" cy="9" r="5.5" fill="#f1c27d" />
      <path d="M14.5 8.5a5.5 5.5 0 0 1 11 0z" fill={kit.hair} />
    </svg>
  );
}

function BallIcon() {
  return (
    <svg className="ballicon" viewBox="0 0 100 100" aria-hidden="true">
      <defs><radialGradient id="bg" cx="35%" cy="30%"><stop offset="0" stopColor="#fff3b0" /><stop offset=".5" stopColor="#ffd23f" /><stop offset="1" stopColor="#e0a400" /></radialGradient>
        <clipPath id="bc"><circle cx="50" cy="50" r="44" /></clipPath></defs>
      <ellipse cx="50" cy="97" rx="34" ry="3" fill="rgba(0,0,0,.25)" />
      <circle cx="50" cy="50" r="44" fill="url(#bg)" />
      <g clipPath="url(#bc)" fill="none" stroke="#1d5fa6" strokeWidth="6">
        <ellipse cx="50" cy="50" rx="20" ry="50" transform="rotate(25 50 50)" />
        <ellipse cx="50" cy="50" rx="50" ry="19" transform="rotate(25 50 50)" />
      </g>
    </svg>
  );
}
