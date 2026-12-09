// Runs one week of play-by-play simulation off the main thread (see js/simcore.js).
//
// Message 1 is the week's inputs; the games are tuned straight away. A week that continues the
// week before it (`chained`) then plays only as far as it knows that week's injuries, which arrive
// either in pieces while that week is still being played ({ type: 'prior-chunk' }) or all at once
// ({ type: 'prior', prior }, also sent at the end of a streamed week; prior null = no earlier week).
// With `stream` the worker reports its own injuries in pieces as it goes ({ type: 'chunk' }).
import { prepare, startPlay } from './simcore.js';

const STEP = 500;
let m = null, run = null, known = 0, prior = null, open = true;
const post = (msg) => self.postMessage(msg);

function pump() {
  if (!run) return;
  const N = m.trials, limit = m.chained && open ? known : N;
  while (run.done < limit) {
    const a = run.done, b = run.advance(Math.min(limit, a + STEP));
    if (m.stream) { const fl = run.flags(a, b); self.postMessage({ type: 'chunk', from: a, to: b, N, pids: a === 0 ? run.pids : null, fl }, [fl.buffer]); }
  }
  if (run.done >= N) {
    const out = run.result();
    self.postMessage({ type: 'done', ...out }, [out.pts.buffer, out.sumSt.buffer, out.fl.buffer, out.hist.buffer, out.nAct.buffer, out.gh.buffer, out.ga.buffer, out.gtc.buffer, out.gwx.buffer]);
    run = null;
  }
}

self.onmessage = (e) => {
  try {
    const d = e.data;
    if (d?.type === 'prior-chunk') {
      // one piece of the previous week: rows are players, columns are trials [from, to)
      if (!open || d.from !== known) return;
      if (!prior) { if (!d.pids || d.N !== m.trials) return; prior = { pids: d.pids, fl: new Uint8Array(d.pids.length * d.N), N: d.N }; run?.setPrior(prior); }
      const n = d.to - d.from;
      for (let p = 0; p < prior.pids.length; p++) prior.fl.set(d.fl.subarray(p * n, (p + 1) * n), p * prior.N + d.from);
      known = d.to;
    } else if (d?.type === 'prior') {
      // the previous week in full (or null). Trials already played from the pieces stay as they are.
      if (d.prior && d.prior.N === m.trials) {
        if (!prior) { prior = d.prior; run?.setPrior(prior); } else if (known < prior.N) prior.fl.set(d.prior.fl);
      }
      open = false;
    } else {
      m = d; known = 0; prior = null; open = !!m.chained;
      run = startPlay(prepare(m, post), m, post);
    }
    pump();
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err?.message || err) });
  }
};
