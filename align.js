// Pairs translated paragraphs with original paragraphs. Pure functions, no DOM.
// A paragraph is { text, kind }, kind being 'p', 'h', 'li' or 'quote'.

// [translated count, original count, penalty]
const MOVES = [
    [1, 1, 0],
    [1, 2, 0.4], [2, 1, 0.4],
    [1, 3, 0.8], [3, 1, 0.8],
    [2, 2, 1.0],
    [0, 1, 1.6], [1, 0, 1.6],
];
const SHARPNESS = 3;        // how strongly cost differences count towards confidence
const MIN_CONFIDENCE = 0.6; // below this the whole original is shown instead
const SMOOTHING = 12;       // keeps very short paragraphs from dominating
const QUOTE = /["“”«»「」『』＂]/;

const total = (list) => list.reduce((sum, p) => sum + p.text.length, 0);
const logAdd = (a, b) => {
    const hi = Math.max(a, b);
    return hi === -Infinity ? hi : hi + Math.log1p(Math.exp(Math.min(a, b) - hi));
};

function groupCost(translated, original, ratio) {
    const lengthGap = Math.abs(Math.log(
        (total(translated) + SMOOTHING) / (total(original) * ratio + SMOOTHING)));
    const quoteGap = translated.some(p => QUOTE.test(p.text)) !== original.some(p => QUOTE.test(p.text));
    const kindGap = translated[0].kind !== original[0].kind;
    return lengthGap + (quoteGap ? 0.5 : 0) + (kindGap ? 0.7 : 0);
}

/**
 * @returns {(number[]|null)[]} For each translated paragraph, the indexes of its original
 * paragraphs, or null when the match is uncertain.
 */
export function alignParagraphs(translated, original) {
    const n = translated.length;
    const m = original.length;
    if (!n || !m) return translated.map(() => null);
    if (n === 1) return [original.map((_, j) => j)];

    const ratio = total(translated) / Math.max(1, total(original));

    // Usual case: the translator kept the paragraph structure.
    if (n === m) {
        const costs = translated.map((p, i) => groupCost([p], [original[i]], ratio));
        const mean = costs.reduce((a, b) => a + b, 0) / n;
        if (mean < 0.6 && Math.max(...costs) < 1.3) return translated.map((_, i) => [i]);
    }

    const grid = (value) => Array.from({ length: n + 1 }, () => new Array(m + 1).fill(value));
    const best = grid(Infinity);      // cheapest path
    const forward = grid(-Infinity);  // log weight of all paths up to a cell
    const backward = grid(-Infinity); // log weight of all paths after a cell
    const step = grid(null);
    const steps = [];
    best[0][0] = 0;
    forward[0][0] = 0;
    backward[n][m] = 0;

    for (let i = 0; i <= n; i++) {
        for (let j = 0; j <= m; j++) {
            for (const [di, dj, penalty] of MOVES) {
                const pi = i - di;
                const pj = j - dj;
                if (pi < 0 || pj < 0) continue;
                const cost = penalty + (di && dj
                    ? groupCost(translated.slice(pi, i), original.slice(pj, j), ratio)
                    : 0);
                const s = { pi, pj, i, j, cost };
                steps.push(s);
                forward[i][j] = logAdd(forward[i][j], forward[pi][pj] - SHARPNESS * cost);
                if (best[pi][pj] + cost < best[i][j]) {
                    best[i][j] = best[pi][pj] + cost;
                    step[i][j] = s;
                }
            }
        }
    }
    for (let k = steps.length - 1; k >= 0; k--) {
        const { pi, pj, i, j, cost } = steps[k];
        backward[pi][pj] = logAdd(backward[pi][pj], backward[i][j] - SHARPNESS * cost);
    }

    const result = new Array(n).fill(null);
    for (let s = step[n][m]; s; s = step[s.pi][s.pj]) {
        if (s.i === s.pi || s.j === s.pj) continue;
        const confidence = Math.exp(
            forward[s.pi][s.pj] - SHARPNESS * s.cost + backward[s.i][s.j] - forward[n][m]);
        if (confidence < MIN_CONFIDENCE) continue;
        const indexes = Array.from({ length: s.j - s.pj }, (_, k) => s.pj + k);
        for (let i = s.pi; i < s.i; i++) result[i] = indexes;
    }
    return result;
}
