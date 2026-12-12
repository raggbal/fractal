/**
 * spec 20261207-1301-outliner-gantt / 20261210-1832-gantt-in-database-view — ガントチャートのデータの形（.out）と計算
 * （outliner-gantt.js の DOM を使わない半分）
 *
 * GDB-AC-1 viewMode 'gantt'（rc.13・rc.14 の 4 つ目のモード）は読むときだけ受けて 'database' + gantt.show（欄を出す印）にする。
 *          gantt.show は出すときだけ書く（MCP の outdoc.ts も同じ OutlinerModel を通る）。3-way merge は top-level の gantt を
 *          キーごとに混ぜる（片方の show と、もう片方の列の割り当てが両方残る）
 * GDB-AC-3 バーの文字は 1 行目の先頭だけ（長い 1 行目で止まらない）。後ろをずらす計算は、ずらしたタスクと祖先だけを計算し直す
 * GT-AC-1 model.gantt（どの列を開始日・終了日・担当者にするか・目盛り）を読み書きする。知らないキー・
 *         知らない目盛りの値は残す。同じ名前の列（7 つの UI の言語の列の名前だけ）があればそれを使う。同じ列を 2 つの役に
 *         使わない。担当者「なし」・消した担当者の列は足さない。決めるだけでは model を変えず、足す列の id は決まった値
 * GT-AC-2 バーの範囲: 自動の親は子の最初〜最後（孫まで）、葉は自分の日付。片方だけ・逆さの日付はバーを出さない
 *         （spec 20261211-1109 で改めた: 印の無い親で自分の日付がそろうものは独立 = 自分の日付の枠 — GPF-AC-1）
 * GT-AC-3 依存関係は後ろのノードの node.gantt.deps（前のノードの id）。画面・MCP の正典（OutlinerModel / outdoc.serializeOut）を
 *         通しても残る。輪の判定は親子が同じ日付の範囲を分け合うのを数える。後ろをずらすのは変えたタスクからたどれる所だけ。
 *         つないだあとで親子・輪になった依存関係は使わない（押し続けない）。同時の編集は 3-way merge で両側とも残る
 */
import { test, expect } from '@playwright/test';
import * as path from 'path';
import { webviewMessages as LOC_EN } from '../../src/i18n/locales/en';
import { webviewMessages as LOC_JA } from '../../src/i18n/locales/ja';
import { webviewMessages as LOC_ZH_CN } from '../../src/i18n/locales/zh-cn';
import { webviewMessages as LOC_ZH_TW } from '../../src/i18n/locales/zh-tw';
import { webviewMessages as LOC_KO } from '../../src/i18n/locales/ko';
import { webviewMessages as LOC_ES } from '../../src/i18n/locales/es';
import { webviewMessages as LOC_FR } from '../../src/i18n/locales/fr';

/* eslint-disable @typescript-eslint/no-var-requires */
const OutlinerModel = require(path.join(__dirname, '../../src/webview/outliner-model.js'));
const G = require(path.join(__dirname, '../../src/webview/outliner-gantt.js'));
const EM = require(path.join(__dirname, '../../src/shared/external-merge.js'));

type Extra = Record<string, unknown>;
function N(id: string, parentId: string | null, children: string[], text: string, extra: Extra = {}) {
    return { id, parentId, children, text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null, ...extra };
}
const COLS = [
    { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 300 },
    { id: 'c_s', type: 'date', name: '開始日', width: 140 },
    { id: 'c_e', type: 'datetime', name: '終了日', width: 140 },
];
const d = (s: string) => G.parseDay(s);

test('GDB-AC-1 model: viewMode "gantt" (rc.13 / rc.14) is read as "database" with the chart shown (gantt.show) and written as "database"; gantt settings are normalized (default scale and a hidden chart not written, unknown keys kept)', () => {
    const m = new OutlinerModel({ rootIds: [], nodes: {}, viewMode: 'gantt', gantt: { start: 'c_s', end: 'c_e', assignee: null, scale: 'week', zoomNext: { a: 1 }, bogus: undefined } });
    expect(m.viewMode).toBe('database');
    expect(OutlinerModel.normalizeViewMode('gantt')).toBe('database');
    const out = m.serialize();
    expect(out.viewMode).toBe('database');
    expect(out.gantt).toEqual({ start: 'c_s', end: 'c_e', assignee: null, scale: 'week', zoomNext: { a: 1 }, show: true }); // 次の版が足したキーも残す
    // 欄を出す印: true のときだけ書く（false・無しは書かない）。次の版の形（true 以外の値）は残す
    expect(OutlinerModel.normalizeGanttSettings({ show: true })).toEqual({ show: true });
    expect(OutlinerModel.normalizeGanttSettings({ show: false })).toEqual({});
    expect(OutlinerModel.normalizeGanttSettings({ show: 'split' })).toEqual({ show: 'split' });
    expect(new OutlinerModel({ rootIds: [], nodes: {}, viewMode: 'database', gantt: { show: false } }).serialize()).not.toHaveProperty('gantt');
    expect(new OutlinerModel({ rootIds: [], nodes: {}, viewMode: 'database', gantt: { show: true } }).serialize().gantt).toEqual({ show: true });
    // ほかのモードの 'gantt' 以外の .out には印を付けない
    expect(new OutlinerModel({ rootIds: [], nodes: {}, viewMode: 'mindmap' }).serialize()).not.toHaveProperty('gantt');
    expect(OutlinerModel.normalizeGanttSettings({ start: '', end: 5, assignee: 0, scale: 'day' })).toEqual({});
    // 次の版の目盛り（知らない文字）は残す（描くときだけ日として扱う）。文字でない値は落とす
    expect(OutlinerModel.normalizeGanttSettings({ scale: 'quarter' })).toEqual({ scale: 'quarter' });
    expect(new OutlinerModel({ rootIds: [], nodes: {}, gantt: { scale: 'quarter' } }).serialize().gantt).toEqual({ scale: 'quarter' });
    expect(OutlinerModel.normalizeGanttSettings({ scale: 5 })).toEqual({});
    expect(OutlinerModel.normalizeGanttSettings([1, 2])).toEqual({});
    // ガントを使わない .out は今までと同じ形（gantt を書かない）
    expect(new OutlinerModel({ rootIds: [], nodes: {} }).serialize()).not.toHaveProperty('gantt');
    expect(new OutlinerModel({ rootIds: [], nodes: {}, gantt: { scale: 'day' } }).serialize()).not.toHaveProperty('gantt');
});

test('GT-AC-3 model: node.gantt.deps (and other node.gantt keys) and the settings survive the canonical model (screen, undo, MCP)', () => {
    const data = {
        version: 1, rootIds: ['a', 'b'], columns: COLS, viewMode: 'database', gantt: { start: 'c_s', end: 'c_e', show: true },
        nodes: {
            a: N('a', null, [], 'A', { columnValues: { c_s: '2026-12-01', c_e: '2026-12-02T18:00' } }),
            b: N('b', null, [], 'B', { gantt: { deps: ['a'], later: true } }),
        },
    };
    // 画面の保存・undo の snapshot・MCP（agent-capability の outdoc.ts）はどれも OutlinerModel を通す
    const m = new OutlinerModel(JSON.parse(JSON.stringify(data)));
    m.addNode(null, 'b', 'C');
    const round = JSON.parse(JSON.stringify(new OutlinerModel(m.serialize()).serialize()));
    expect(round.nodes.b.gantt).toEqual({ deps: ['a'], later: true });
    expect(round.gantt).toEqual({ start: 'c_s', end: 'c_e', show: true });
    expect(round.viewMode).toBe('database');
    expect(round.rootIds).toHaveLength(3);
});

test('GT-AC-1 core: the Gantt columns — planning does not change the model; same-name columns (any UI language), never one column for two roles, fixed ids for new ones, assignee "none" is kept, a removed assignee column is not added back, idempotent', () => {
    const opts = { labels: { start: '開始日', end: '終了日', assignee: '担当者' } };
    // 英語の名前の列も同じ列とみなす。形の違う同じ名前の列は使わず、名前を分けて足す
    const m: any = new OutlinerModel({
        rootIds: [], nodes: {},
        columns: [
            { id: 'col_outliner', type: 'outliner', name: 'Outline' },
            { id: 't', type: 'text', name: '担当者' },
            { id: 's', type: 'date', name: 'start date' },
            { id: 'e', type: 'datetime', name: 'Fecha de fin' },
        ],
    });
    const before = JSON.stringify(m.serialize());
    const plan = G.planColumns(m, opts);
    expect(JSON.stringify(m.serialize())).toBe(before); // 決めるだけでは model を変えない（通っただけで列が増えない）
    expect([plan.start.id, plan.end.id, plan.assignee.id]).toEqual(['s', 'e', 'col_gantt_assignee']);
    expect(plan.pending).toEqual({ start: true, end: true, assignee: true });
    expect(G.ensureColumns(m, opts)).toBe(true);
    expect(m.gantt).toEqual({ start: 's', end: 'e', assignee: 'col_gantt_assignee' });
    expect(m.columns.map((c: any) => c.name)).toEqual(['Outline', '担当者', 'start date', 'Fecha de fin', '担当者 2']);
    expect(m.columns[4]).toMatchObject({ id: 'col_gantt_assignee', type: 'multiselect', options: [] });
    expect(G.ensureColumns(m, opts)).toBe(false); // 2 回目は何も変えない
    // 開始と終了が同じ列を指していたら、終了は別の列にする
    m.gantt = { start: 's', end: 's', assignee: null };
    expect(G.ensureColumns(m, opts)).toBe(true);
    expect(m.gantt.start).toBe('s');
    expect(m.gantt.end).toBe('e');
    expect(m.gantt.assignee).toBeNull(); // 「なし」は足さない
    // 消された終了日の列を指していたら同じ名前の列を探し、無ければ決まった id で足す
    m.columns = m.columns.filter((c: any) => c.id !== 'e');
    G.ensureColumns(m, opts);
    const end = m.columns.find((c: any) => c.id === m.gantt.end);
    expect(end).toMatchObject({ id: 'col_gantt_end', type: 'date', name: '終了日' });
    expect(G.resolveColumns(m).end.id).toBe('col_gantt_end');
    // Database Mode で担当者の列を消した → 足し直さない（「なし」と同じ）
    m.gantt.assignee = 'col_gantt_assignee';
    m.columns = m.columns.filter((c: any) => c.id !== 'col_gantt_assignee');
    expect(G.planColumns(m, opts).assignee).toBeNull();
    const n = m.columns.length;
    G.ensureColumns(m, opts);
    expect(m.columns).toHaveLength(n);
    // 決まった id が別の形の列に使われていたら番号を付ける
    const m2: any = new OutlinerModel({ rootIds: [], nodes: {}, columns: [{ id: 'col_gantt_start', type: 'text', name: 'Memo' }] });
    expect(G.planColumns(m2, opts).start.id).toBe('col_gantt_start_2');
});

test('GT-AC-1 core: "the same name" is exactly the column names of the 7 UI languages (no wider names such as "Start" / "End" / "Fin")', () => {
    const locales: any[] = [LOC_EN, LOC_JA, LOC_ZH_CN, LOC_ZH_TW, LOC_KO, LOC_ES, LOC_FR];
    const names = (k: string) => Array.from(new Set(locales.map((l) => l[k]))).sort();
    expect([...G.COLUMN_NAMES.start].sort()).toEqual(names('outlinerGanttColStart'));
    expect([...G.COLUMN_NAMES.end].sort()).toEqual(names('outlinerGanttColEnd'));
    expect([...G.COLUMN_NAMES.assignee].sort()).toEqual(names('outlinerGanttColAssignee'));
    const m = new OutlinerModel({
        rootIds: [], nodes: {},
        columns: [{ id: 'x1', type: 'date', name: 'Start' }, { id: 'x2', type: 'date', name: 'End' }, { id: 'x3', type: 'date', name: 'Fin' }, { id: 'x4', type: 'multiselect', name: 'Assignees' }],
    });
    const plan = G.planColumns(m, { labels: { start: 'Start date', end: 'End date', assignee: 'Assignee' } });
    expect([plan.start.id, plan.end.id, plan.assignee.id]).toEqual(['col_gantt_start', 'col_gantt_end', 'col_gantt_assignee']);
});

test('GT-AC-2 core: bar spans — an auto parent from its children (all levels), else its own dates; one date only / end before start = no bar (a parent with both of its own dates and no mark is independent — spec 20261211-1109 D1)', () => {
    const data = {
        rootIds: ['p', 'x', 'y', 'z', 'q'], columns: COLS, gantt: { start: 'c_s', end: 'c_e' },
        nodes: {
            // 印（gantt.auto）のある親は自動: 自分の日付（前に書いた値）は使わない
            p: N('p', null, ['a', 'k'], 'P', { columnValues: { c_s: '2026-01-01', c_e: '2026-01-02' }, gantt: { auto: true } }),
            a: N('a', 'p', [], 'A', { columnValues: { c_s: '2026-12-03', c_e: '2026-12-05T09:30' } }),
            k: N('k', 'p', ['k1'], 'K'),
            k1: N('k1', 'k', [], 'K1', { columnValues: { c_s: '2026-12-10', c_e: '2026-12-12' } }),
            x: N('x', null, [], 'X', { columnValues: { c_s: '2026-12-01' } }),
            y: N('y', null, [], 'Y', { columnValues: { c_s: '2026-12-09', c_e: '2026-12-01' } }),
            z: N('z', null, [], 'Z', { columnValues: { c_s: '2026-02-30', c_e: '2026-03-01' } }),
            q: N('q', null, ['q1'], 'Q', { columnValues: { c_s: '2026-12-20', c_e: '2026-12-21' } }),
            q1: N('q1', 'q', [], 'Q1'),
        },
    };
    const m = new OutlinerModel(data);
    const spans = G.computeSpans(m, G.collectOwnDates(m, G.resolveColumns(m)));
    expect(spans.p).toEqual({ start: d('2026-12-03'), end: d('2026-12-12'), summary: true }); // 孫 k1 まで。自分の日付は使わない
    expect(spans.k).toEqual({ start: d('2026-12-10'), end: d('2026-12-12'), summary: true });
    expect(spans.a).toEqual({ start: d('2026-12-03'), end: d('2026-12-05'), summary: false });
    expect(spans.x).toBeNull();
    expect(spans.y).toBeNull();
    expect(spans.z).toBeNull(); // 2 月 30 日は日付ではない
    // 日付のある子が無い親で、自分の日付がそろう（印なし）: 独立 — 自分の日付の枠（子の範囲は無い。spec 20261211-1109 D1）
    expect(spans.q).toEqual({ start: d('2026-12-20'), end: d('2026-12-21'), summary: true, independent: true, childSpan: null });
    expect(G.formatDay(d('2026-12-31') + 1)).toBe('2027-01-01');
    expect(G.parseDay('2026-13-01')).toBeNull();
    expect(G.valueForColumn({ type: 'datetime' }, d('2026-12-08'), '2026-12-02T18:00')).toBe('2026-12-08T18:00');
    expect(G.valueForColumn({ type: 'datetime' }, d('2026-12-08'), '')).toBe('2026-12-08T00:00');
    expect(G.valueForColumn({ type: 'date' }, d('2026-12-08'), 'x')).toBe('2026-12-08');
});

function chain(deps: Record<string, string[]>) {
    const day = (a: string, b: string) => ({ c_s: a, c_e: b });
    return new OutlinerModel({
        rootIds: ['p', 'c', 'd', 'e', 'u'], columns: COLS, gantt: { start: 'c_s', end: 'c_e' },
        nodes: {
            p: N('p', null, ['a', 'b'], 'P', { gantt: deps.p ? { deps: deps.p } : undefined }),
            a: N('a', 'p', [], 'A', { columnValues: day('2026-12-01', '2026-12-03'), gantt: deps.a ? { deps: deps.a } : undefined }),
            b: N('b', 'p', [], 'B', { columnValues: day('2026-12-04', '2026-12-06'), gantt: deps.b ? { deps: deps.b } : undefined }),
            c: N('c', null, [], 'C', { columnValues: day('2026-12-07', '2026-12-08'), gantt: deps.c ? { deps: deps.c } : undefined }),
            d: N('d', null, [], 'D', { columnValues: day('2026-12-09', '2026-12-10'), gantt: deps.d ? { deps: deps.d } : undefined }),
            e: N('e', null, [], 'E', { columnValues: day('2026-12-02', '2026-12-02'), gantt: deps.e ? { deps: deps.e } : undefined }),
            u: N('u', null, [], 'U (unrelated, overlapping its predecessor)', { columnValues: day('2026-12-01', '2026-12-01'), gantt: deps.u ? { deps: deps.u } : undefined }),
        },
    });
}

test('GT-AC-3 core: links that would go round in a circle are refused, counting parents and children as one range', () => {
    const m = chain({ c: ['b'], d: ['c'] });
    expect(G.checkLink(m, 'd', 'b')).toBe('cycle');   // b → c → d → b
    expect(G.checkLink(m, 'd', 'p')).toBe('cycle');   // p は b を含む
    expect(G.checkLink(m, 'd', 'a')).toBeNull();      // a は b と別のタスク（d → a は輪にならない）
    expect(G.checkLink(m, 'p', 'a')).toBe('family');
    expect(G.checkLink(m, 'a', 'p')).toBe('family');
    expect(G.checkLink(m, 'c', 'c')).toBe('self');
    expect(G.checkLink(m, 'b', 'c')).toBe('exists');
    expect(G.checkLink(m, 'a', 'b')).toBeNull();
    expect(G.checkLink(m, 'a', 'missing')).toBe('missing');
    // 親の後ろにつながる子からの輪: p → c かつ c → a（a は p の子）は輪
    const m2 = chain({ c: ['p'] });
    expect(G.checkLink(m2, 'c', 'a')).toBe('cycle');
    // 依存関係の id は落ちたもの・自分・重なりを読まない
    const m3 = chain({ c: ['b', 'b', 'c', 'gone'] });
    expect(G.depsOf(m3, 'c')).toEqual(['b']);
    G.setDeps(m3.nodes.c, []);
    expect(m3.nodes.c).not.toHaveProperty('gantt');
    m3.nodes.d.gantt = { deps: ['c'], later: 1 };
    G.setDeps(m3.nodes.d, []);
    expect(m3.nodes.d.gantt).toEqual({ later: 1 });
});

test('GT-AC-3 core: pushing successors follows only the chain from the changed task, keeps durations, never pulls back, stops on cyclic data', () => {
    const m = chain({ c: ['b'], d: ['c'], u: ['e'] });
    const cols = G.resolveColumns(m);
    const dates = G.collectOwnDates(m, cols);
    dates.b = { start: d('2026-12-06'), end: d('2026-12-08') }; // b を 2 日後ろへ
    const moved = G.pushSuccessors(m, dates, ['b']).sort();
    expect(moved).toEqual(['c', 'd']);
    expect(dates.c).toEqual({ start: d('2026-12-09'), end: d('2026-12-10') });
    expect(dates.d).toEqual({ start: d('2026-12-11'), end: d('2026-12-12') });
    expect(dates.u).toEqual({ start: d('2026-12-01'), end: d('2026-12-01') }); // e → u は重なっているが、今の操作と関係ない
    // 前を前へ戻しても後ろは戻さない
    dates.b = { start: d('2026-12-01'), end: d('2026-12-02') };
    expect(G.pushSuccessors(m, dates, ['b'])).toEqual([]);
    expect(dates.c.start).toBe(d('2026-12-09'));
    // 親のバーの後ろ: p（a + b）→ c。a を伸ばすと親が伸び、c → d も押す
    const mp = chain({ c: ['p'], d: ['c'] });
    const dp = G.collectOwnDates(mp, G.resolveColumns(mp));
    dp.a = { start: d('2026-12-01'), end: d('2026-12-07') };
    expect(G.pushSuccessors(mp, dp, ['a']).sort()).toEqual(['c', 'd']);
    expect(dp.c.start).toBe(d('2026-12-08'));
    // 後ろが親なら中の日付のあるノードを全部同じだけずらす
    const mq = chain({ p: ['e'] });
    const dq = G.collectOwnDates(mq, G.resolveColumns(mq));
    dq.e = { start: d('2026-12-05'), end: d('2026-12-05') };
    expect(G.pushSuccessors(mq, dq, ['e']).sort()).toEqual(['a', 'b']);
    expect(dq.a).toEqual({ start: d('2026-12-06'), end: d('2026-12-08') });
    expect(dq.b).toEqual({ start: d('2026-12-09'), end: d('2026-12-11') });
    // 輪のあるデータ（古い版・外の書き換え・3-way merge で入ったもの）でも止まり、輪の上の依存関係では押さない（値で）
    const mc = chain({ c: ['d'], d: ['c'] });
    const dc = G.collectOwnDates(mc, G.resolveColumns(mc));
    dc.c = { start: d('2026-12-09'), end: d('2026-12-10') };
    const t0 = Date.now();
    expect(G.pushSuccessors(mc, dc, ['c'])).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(dc.c).toEqual({ start: d('2026-12-09'), end: d('2026-12-10') });
    expect(dc.d).toEqual({ start: d('2026-12-09'), end: d('2026-12-10') });
    // 前のタスクの終わりの次の日（祖先の前も数える）
    const me = chain({ p: ['e'], b: ['c'] });
    const spans = G.computeSpans(me, G.collectOwnDates(me, G.resolveColumns(me)));
    expect(G.earliestStart(me, spans, 'b')).toBe(d('2026-12-09'));
    expect(G.earliestStart(me, spans, 'a')).toBe(d('2026-12-03'));
    expect(G.earliestStart(me, spans, 'c')).toBeNull();
});

const day = (a: string, b: string) => ({ c_s: a, c_e: b });
const GCOLS = { start: 'c_s', end: 'c_e' };
const span = (a: string, b: string) => ({ start: d(a), end: d(b) });

test('GT-AC-3 core: a dependency that became parent ↔ child after it was made (Tab / move) is not used — a 1-day move stays 1 day, nothing jumps', () => {
    // Design → Review をつないだあと、Review を Design の子にした（Outliner の Tab）。Review → Build は使える
    const m1 = new OutlinerModel({
        rootIds: ['a', 'q'], columns: COLS, gantt: GCOLS,
        nodes: {
            a: N('a', null, ['r'], 'Design', { columnValues: day('2026-12-07', '2026-12-09') }),
            r: N('r', 'a', [], 'Review', { columnValues: day('2026-12-10', '2026-12-11'), gantt: { deps: ['a'] } }),
            q: N('q', null, [], 'Build', { columnValues: day('2026-12-14', '2026-12-16'), gantt: { deps: ['r'] } }),
        },
    });
    const info1 = G.analyzeLinks(m1);
    expect(info1.links.map((L: any) => [L.from, L.to, L.invalid])).toEqual([['a', 'r', 'family'], ['r', 'q', null]]);
    const d1 = G.collectOwnDates(m1, G.resolveColumns(m1));
    expect(G.earliestStart(m1, G.computeSpans(m1, d1), 'r')).toBeNull(); // 親（自分を含む）の終わりは下限にならない
    d1.r = span('2026-12-09', '2026-12-10');   // −1 日
    expect(G.pushSuccessors(m1, d1, ['r'])).toEqual([]);
    expect(d1.r).toEqual(span('2026-12-09', '2026-12-10'));
    expect(d1.q).toEqual(span('2026-12-14', '2026-12-16'));
    d1.r = span('2026-12-11', '2026-12-12');   // +1 日（元から）
    expect(G.pushSuccessors(m1, d1, ['r'])).toEqual([]);
    expect(d1.a).toEqual(span('2026-12-07', '2026-12-09')); // 親の自分の日付も動かない

    // 子 → 親（d → c をつないだあと、d を c の子にした）: +1 日で兄弟まで押さない
    const m2 = new OutlinerModel({
        rootIds: ['c'], columns: COLS, gantt: GCOLS,
        nodes: {
            c: N('c', null, ['k', 'dd'], 'C', { gantt: { deps: ['dd'] } }),
            k: N('k', 'c', [], 'K', { columnValues: day('2026-12-01', '2026-12-02') }),
            dd: N('dd', 'c', [], 'D', { columnValues: day('2026-12-03', '2026-12-04') }),
        },
    });
    const d2 = G.collectOwnDates(m2, G.resolveColumns(m2));
    d2.dd = span('2026-12-04', '2026-12-05');
    expect(G.pushSuccessors(m2, d2, ['dd'])).toEqual([]);
    expect(d2.k).toEqual(span('2026-12-01', '2026-12-02'));
    expect(d2.dd).toEqual(span('2026-12-04', '2026-12-05'));

    // 親 → 子の使っていないつながりがあっても、同じ親の兄弟どうしのつながりは使える（輪の判定にも入れない）
    const m3 = chain({ a: ['p'], b: ['a'] });   // p → a（family・使わない）、a → b（使う）
    const info3 = G.analyzeLinks(m3);
    expect(info3.links.map((L: any) => [L.from, L.to, L.invalid]).sort()).toEqual([['a', 'b', null], ['p', 'a', 'family']]);
    expect(G.checkLink(m3, 'a', 'c', info3)).toBeNull();
    const d3 = G.collectOwnDates(m3, G.resolveColumns(m3));
    d3.a = span('2026-12-03', '2026-12-05');   // a の終わりが b（12/04–06）に重なる → b は 12/06 から
    expect(G.pushSuccessors(m3, d3, ['a'])).toEqual(['b']);
    expect(d3.b).toEqual(span('2026-12-06', '2026-12-08'));
});

test('GT-AC-3 core: a circle kept by a merge (A→B on one computer, B→A on the other) is not used; with many other links a 1-day move pushes each valid successor once and nothing by years', () => {
    // c ↔ d の輪 + c → e（使える）+ 関係の無い 30 本の鎖
    const nodes: Record<string, unknown> = {
        c: N('c', null, [], 'C', { columnValues: day('2026-12-07', '2026-12-08'), gantt: { deps: ['d'] } }),
        d: N('d', null, [], 'D', { columnValues: day('2026-12-09', '2026-12-10'), gantt: { deps: ['c'] } }),
        e: N('e', null, [], 'E', { columnValues: day('2026-12-09', '2026-12-09'), gantt: { deps: ['c'] } }),
    };
    const rootIds = ['c', 'd', 'e'];
    for (let i = 1; i <= 31; i++) {
        const id = 't' + i;
        rootIds.push(id);
        nodes[id] = N(id, null, [], 'T' + i, { columnValues: day('2027-01-' + String(i).padStart(2, '0'), '2027-01-' + String(i).padStart(2, '0')), gantt: i > 1 ? { deps: ['t' + (i - 1)] } : undefined });
    }
    const m = new OutlinerModel({ rootIds, columns: COLS, gantt: GCOLS, nodes });
    const info = G.analyzeLinks(m);
    expect(info.links.filter((L: any) => L.invalid).map((L: any) => [L.from, L.to, L.invalid]).sort()).toEqual([['c', 'd', 'cycle'], ['d', 'c', 'cycle']]);
    expect(info.valid).toHaveLength(31); // c → e と 30 本の鎖
    const dates = G.collectOwnDates(m, G.resolveColumns(m));
    const before = JSON.parse(JSON.stringify(dates));
    dates.c = span('2026-12-08', '2026-12-09');   // c を +1 日
    expect(G.pushSuccessors(m, dates, ['c']).sort()).toEqual(['e']);
    expect(dates.c).toEqual(span('2026-12-08', '2026-12-09'));   // 動かしたタスクは押し返さない
    expect(dates.d).toEqual(before.d);                          // 輪の上の依存関係では押さない
    expect(dates.e).toEqual(span('2026-12-10', '2026-12-10'));   // 使える後ろは 1 回だけ（+1 日）
    for (let i = 1; i <= 31; i++) { expect(dates['t' + i]).toEqual(before['t' + i]); }
    // 輪の判定は使っている依存関係だけで（使っていない輪があっても、別のつなぎ方は断らない）
    expect(G.checkLink(m, 'e', 't1', info)).toBeNull();
    expect(G.checkLink(m, 'e', 'c', info)).toBe('cycle'); // c → e → c は使うつながりだけでも輪
});

test('GT-AC-2 core: pushing a successor that is an auto parent moves its dated children only — the push does not write the parent; saving writes the parent\'s dates from its children (spec 20261211-1109 D1 / D4: an independent parent moves with its frame — see its tests)', () => {
    const m = new OutlinerModel({
        rootIds: ['z', 'p'], columns: COLS, gantt: GCOLS,
        nodes: {
            z: N('z', null, [], 'Z', { columnValues: day('2026-12-01', '2026-12-03') }),
            // 印のある親（自動）: 前に書いた自分の値（11/01–11/02）は描くのにも押すのにも使わない
            p: N('p', null, ['a'], 'P', { columnValues: day('2026-11-01', '2026-11-02'), gantt: { deps: ['z'], auto: true } }),
            a: N('a', 'p', [], 'A', { columnValues: day('2026-12-04', '2026-12-05') }),
        },
    });
    const dates = G.collectOwnDates(m, G.resolveColumns(m));
    dates.z = span('2026-12-04', '2026-12-06');   // z を +3 日
    expect(G.pushSuccessors(m, dates, ['z'])).toEqual(['a']);
    expect(dates.a).toEqual(span('2026-12-07', '2026-12-08'));
    expect(dates.p).toEqual(span('2026-11-01', '2026-11-02'));   // 押す計算は自動の親の値を書かない
    // 保存（serialize — 画面・MCP の正典）で、自動の親の日付は子の最初〜最後に書き直される（終了日は Date & Time の列）
    const m2: any = new OutlinerModel(JSON.parse(JSON.stringify(m.serialize())));
    expect(m2.nodes.p.columnValues).toEqual({ c_s: '2026-12-04', c_e: '2026-12-05T00:00' });
    // Database Mode で z の終了日を打ち直したときも同じ計算（pushAfterDateEdit — 列に書く）
    m2.nodes.z.columnValues.c_e = '2026-12-06';
    const r = G.pushAfterDateEdit(m2, 'z', 'c_e');
    expect(r).toEqual({ ids: ['a'], start: 'c_s', end: 'c_e' });
    expect(m2.nodes.a.columnValues).toEqual({ c_s: '2026-12-07', c_e: '2026-12-08T00:00' }); // 終了日は Date & Time の列
    expect(m2.nodes.p.columnValues).toEqual({ c_s: '2026-12-04', c_e: '2026-12-05T00:00' });   // 押すだけでは親を書かない
    expect(m2.serialize().nodes.p.columnValues).toEqual({ c_s: '2026-12-07', c_e: '2026-12-08T00:00' });   // 保存で子から
    expect(G.pushAfterDateEdit(m2, 'z', 'other_col')).toEqual({ ids: [] }); // Gantt の列でなければ何もしない
});

test('GT-AC-3 core: ids are looked up as the object\'s own keys — deps such as "toString" / "constructor" are not nodes (no NaN), a node whose id is "constructor" still works', () => {
    const m = new OutlinerModel({
        rootIds: ['constructor', 'b', 'c'], columns: COLS, gantt: GCOLS,
        nodes: {
            constructor: N('constructor', null, [], 'K', { columnValues: day('2026-12-01', '2026-12-02') }),
            b: N('b', null, [], 'B', { columnValues: day('2026-12-03', '2026-12-04'), gantt: { deps: ['constructor', 'toString', 'hasOwnProperty', '__proto__'] } }),
            c: N('c', null, [], 'C', { columnValues: day('2026-12-05', '2026-12-06'), gantt: { deps: ['toString', 'valueOf'] } }),
        },
    });
    expect(G.depsOf(m, 'b')).toEqual(['constructor']);
    expect(G.depsOf(m, 'c')).toEqual([]);
    expect(G.checkLink(m, 'toString', 'c')).toBe('missing');
    const dates = G.collectOwnDates(m, G.resolveColumns(m));
    dates.c = span('2026-12-06', '2026-12-07');
    expect(G.pushSuccessors(m, dates, ['c'])).toEqual([]);
    dates.constructor = span('2026-12-02', '2026-12-03');   // constructor を +1 日 → b を押す
    expect(G.pushSuccessors(m, dates, ['constructor'])).toEqual(['b']);
    expect(dates.b).toEqual(span('2026-12-04', '2026-12-05'));
    for (const id of Object.keys(dates)) { expect(Number.isFinite(dates[id].start) && Number.isFinite(dates[id].end)).toBe(true); }
    expect(Object.keys(G.computeSpans(m, dates)).sort()).toEqual(['b', 'c', 'constructor']);
});

test('GT-AC-3 core: writing deps keeps what this version does not read (a next version\'s objects, ids of nodes not in this file); pasted nodes get their deps re-pointed', () => {
    const future = { id: 'b', type: 'start-to-start', lagDays: 2 };
    const node: any = { gantt: { deps: [future, 'gone', 'a'], later: 1 } };
    G.addDep(node, 'b');
    expect(node.gantt.deps).toEqual([future, 'gone', 'a', 'b']);
    G.addDep(node, 'b');
    expect(node.gantt.deps).toEqual([future, 'gone', 'a', 'b']);
    G.removeDep(node, 'a');
    expect(node.gantt).toEqual({ deps: [future, 'gone', 'b'], later: 1 });
    // 貼り付け: 貼った中どうしは新しい id へ、同じファイルなら外の前のタスクも残す（別のファイルでは落とす）
    expect(G.remapGantt({ deps: ['x', 'y', future] }, { x: 'x2' }, true)).toEqual({ deps: ['x2', 'y', future] });
    expect(G.remapGantt({ deps: ['x', 'y'] }, { x: 'x2' }, false)).toEqual({ deps: ['x2'] });
    expect(G.remapGantt({ deps: ['y'] }, {}, false)).toBeNull();
    const other: any = { gantt: { deps: ['x', 'z'] } };
    expect(G.renameDepsIn(other, { x: 'x2' })).toBe(true);
    expect(other.gantt.deps).toEqual(['x2', 'z']);
});

test('GT-AC-1 / GT-AC-3 core: two computers that start using Gantt before a sync make the same columns (fixed ids), and the 3-way merge keeps both sides\' dates, dependencies and other column values', () => {
    const outline = { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 300 };
    const base = {
        version: 1, rootIds: ['a', 'b', 'x'], columns: [outline, { id: 'st', type: 'text', name: 'Status' }],
        nodes: { a: N('a', null, [], 'A'), b: N('b', null, [], 'B'), x: N('x', null, [], 'X', { columnValues: { st: 'todo' }, gantt: { deps: ['a'] } }) },
    };
    const clone = (o: unknown) => JSON.parse(JSON.stringify(o));
    // 機械 A（日本語）と機械 B（英語）が、それぞれ初めて Gantt で日付を書く
    const mA: any = new OutlinerModel(clone(base));
    G.ensureColumns(mA, { labels: { start: '開始日', end: '終了日', assignee: '担当者' } });
    mA.nodes.a.columnValues = { col_gantt_start: '2026-12-01', col_gantt_end: '2026-12-02' };
    mA.nodes.x.gantt.deps = ['a', 'b'];
    mA.nodes.x.columnValues.col_gantt_start = '2026-12-05';
    const mB: any = new OutlinerModel(clone(base));
    G.ensureColumns(mB, { labels: { start: 'Start date', end: 'End date', assignee: 'Assignee' } });
    mB.nodes.b.columnValues = { col_gantt_start: '2026-12-03', col_gantt_end: '2026-12-04' };
    mB.nodes.x.gantt.deps = ['a', 'd-missing'];
    mB.nodes.x.columnValues.st = 'done';
    const r = EM.mergeOutData(clone(base), mA.serialize(), mB.serialize());
    expect(r.conflicts).toEqual([]);
    const mm = new OutlinerModel(r.data);
    const dates = G.collectOwnDates(mm, G.resolveColumns(mm));
    expect(Object.keys(dates).sort()).toEqual(['a', 'b']);   // B の日付が指す列の定義もある（id が同じ）
    expect(r.data.nodes.x.gantt.deps).toEqual(['a', 'b', 'd-missing']);   // 両側が足した前のタスクは両方残る
    expect(r.data.nodes.x.columnValues).toEqual({ st: 'done', col_gantt_start: '2026-12-05' });   // 別の列は両方
    // 片側が外し、もう片側が足した: 外したものは外れ、足したものは残る
    const b2 = clone(r.data);
    const o2 = clone(b2); o2.nodes.x.gantt.deps = ['a', 'd-missing'];
    const t2 = clone(b2); t2.nodes.x.gantt.deps = ['a', 'b', 'd-missing', 'c'];
    expect(EM.mergeOutData(b2, o2, t2).data.nodes.x.gantt.deps).toEqual(['a', 'd-missing', 'c']);
    // 片側が全部外して node.gantt ごと消え、もう片側が足した: 足したものだけ残る
    const o3 = clone(b2); delete o3.nodes.x.gantt;
    const t3 = clone(b2); t3.nodes.x.gantt.deps = ['a', 'b', 'd-missing', 'e'];
    expect(EM.mergeOutData(b2, o3, t3).data.nodes.x.gantt).toEqual({ deps: ['e'] });
});

test('GDB-AC-1 core: the .out 3-way merge (S3 sync / a change from outside while editing) merges the chart settings key by key — one side showed or hid the chart, the other switched the end column: both stay; the same key changed on both sides keeps ours', () => {
    const clone = (o: unknown) => JSON.parse(JSON.stringify(o));
    const node = (id: string) => ({ id, parentId: null, children: [], text: id });
    const base = { rootIds: ['a'], nodes: { a: node('a') }, viewMode: 'database', gantt: { start: 'c_s', end: 'c_e' } };
    const showed = { ...clone(base), gantt: { start: 'c_s', end: 'c_e', show: true } };       // こちらは欄を出しただけ
    const switched = { ...clone(base), gantt: { start: 'c_s', end: 'c_due' } };              // あちらは「使う列」で終了日を替えた
    expect(EM.mergeOutData(clone(base), clone(showed), clone(switched)).data.gantt).toEqual({ start: 'c_s', end: 'c_due', show: true });
    expect(EM.mergeOutData(clone(base), clone(switched), clone(showed)).data.gantt).toEqual({ start: 'c_s', end: 'c_due', show: true });
    // 目盛りと割り当て（前からの欄）も同じ
    const scaled = { ...clone(base), gantt: { start: 'c_s', end: 'c_e', scale: 'week' } };
    expect(EM.mergeOutData(clone(base), clone(scaled), clone(switched)).data.gantt).toEqual({ start: 'c_s', end: 'c_due', scale: 'week' });
    // 隠した（show を消した）と、終了日を替えた: 隠したまま・替えたまま
    const shownBase = clone(showed);
    const hidden = { ...clone(shownBase), gantt: { start: 'c_s', end: 'c_e' } };
    const switchedShown = { ...clone(shownBase), gantt: { start: 'c_s', end: 'c_due', show: true } };
    expect(EM.mergeOutData(clone(shownBase), clone(hidden), clone(switchedShown)).data.gantt).toEqual({ start: 'c_s', end: 'c_due' });
    // 同じキーを両方が別の値に: こちら（ours — ほかの欄と同じ）
    const otherEnd = { ...clone(base), gantt: { start: 'c_s', end: 'c_x' } };
    expect(EM.mergeOutData(clone(base), clone(switched), clone(otherEnd)).data.gantt).toEqual({ start: 'c_s', end: 'c_due' });
    // 片方だけが変えたときは今までどおり（丸ごと）
    expect(EM.mergeOutData(clone(base), clone(base), clone(showed)).data.gantt).toEqual({ start: 'c_s', end: 'c_e', show: true });
    expect(EM.mergeOutData(clone(base), clone(showed), clone(base)).data.gantt).toEqual({ start: 'c_s', end: 'c_e', show: true });
});

test('GDB-AC-3 core: the bar text uses only the start of a very long first line — an .out received from outside whose first line is 30,000 unclosed "[" does not freeze the screen; marks and link URLs are still removed and a surrogate pair is not cut', () => {
    const t0 = Date.now();
    const label = G.labelText('['.repeat(30000));
    const ms = Date.now() - t0;
    expect(label.length).toBeLessThanOrEqual(300);
    expect(ms).toBeLessThan(200);
    expect(G.labelText('Build [spec](https://example.com/spec)\nsecond line')).toBe('Build spec');   // 書式の印は画面（OutlinerCell）で外す — e2e の GDB-AC-3
    const long = G.labelText('see [doc](https://example.com/a) ' + 'x'.repeat(1000));
    expect(long.startsWith('see doc x')).toBe(true);
    expect(long.length).toBeLessThanOrEqual(300);
    // 300 文字目がサロゲートペアの前半なら、その手前で切る（後半だけが残らない）
    const emoji = G.labelText('a'.repeat(299) + '\u{1F600}' + 'b');
    expect(emoji).toBe('a'.repeat(299));
});

test('GDB-AC-3 core: pushing successors along a long chain recomputes only the moved tasks and their parents (node reads grow with the chain, not with chain × nodes); the result is the same', () => {
    const n = 1500;
    const nodes: Record<string, any> = {};
    const rootIds: string[] = [];
    for (let i = 0; i < n; i++) {
        const id = 't' + i;
        rootIds.push(id);
        nodes[id] = N(id, null, [], 'T' + i, {
            columnValues: { c_s: '2026-12-01', c_e: '2026-12-02' },   // 全部同じ日（重なる）→ 先頭を動かすと全部をずらす
            ...(i > 0 ? { gantt: { deps: ['t' + (i - 1)] } } : {}),
        });
    }
    // 親の下の鎖（親のバーは子から — ずらしたあとも子の最初〜最後）
    nodes.p = N('p', null, ['k0', 'k1'], 'P');
    nodes.k0 = N('k0', 'p', [], 'K0', { columnValues: { c_s: '2026-12-01', c_e: '2026-12-01' }, gantt: { deps: ['t' + (n - 1)] } });
    nodes.k1 = N('k1', 'p', [], 'K1', { columnValues: { c_s: '2026-12-01', c_e: '2026-12-03' }, gantt: { deps: ['k0'] } });
    rootIds.push('p');
    const model: any = { rootIds, nodes, columns: COLS };
    const cols = { start: COLS[1], end: COLS[2] };
    const info = G.analyzeLinks(model);
    const dates = G.collectOwnDates(model, cols);
    let reads = 0;
    const counted = { ...model, nodes: new Proxy(nodes, { get(target, key, recv) { reads++; return Reflect.get(target, key, recv); } }) };
    const moved = G.pushSuccessors(counted, dates, ['t0'], info);
    expect(moved.length).toBe(n - 1 + 2);
    expect(reads).toBeLessThan(40 * n);   // 全部を計算し直すと 1500 × (1500 × 数回) ≈ 数百万
    // ずらした結果: t(i) は前の終わりの次の日から（長さ 2 日のまま）
    expect([dates.t1.start - dates.t0.start, dates.t2.start - dates.t0.start, dates['t' + (n - 1)].start - dates.t0.start]).toEqual([2, 4, 2 * (n - 1)]);
    const lastEnd = dates['t' + (n - 1)].end;
    expect(dates.k0).toEqual({ start: lastEnd + 1, end: lastEnd + 1 });
    expect(dates.k1).toEqual({ start: lastEnd + 2, end: lastEnd + 4 });
    const spans = G.computeSpans(model, dates);
    expect(spans.p).toEqual({ start: lastEnd + 1, end: lastEnd + 4, summary: true });
});

// ─────────────────────────────── spec 20261211-1109-gantt-parent-frame ───────────────────────────────
// GPF-AC-1 親の状態（印あり = 自動・印なし + 両方の日付 = 独立・それ以外 = 自動）・自動の親の日付（子の最初〜最後・孫・独立の子は枠と
//          中の子の両方・折りたたんだ / 済みで隠れる子も）・子の日付が無い / 子がいないとき・独立の親のはみ出し（余裕は知らせない）・
//          保存の書き直し（何度回しても同じ・自動の親が無ければ 1 byte も変えない）
// GPF-AC-3 依存関係: 独立の親が前なら枠の終わりで決まり、子のはみ出しでは後ろを押さない。後ろなら枠と子孫がまとめてずれる。自動の親は
//          今までどおり。まとめて動かすときは、まとまりの外の前のタスクより前へ行かない
const GC = OutlinerModel.GanttCore;

/** 開始日・終了日の列（c_s Date / c_e Date & Time）を使う計画（gantt の列の割り当てあり） */
function gpf(nodes: Record<string, any>, rootIds: string[]) {
    return new OutlinerModel(JSON.parse(JSON.stringify({ version: 1, rootIds, columns: COLS, gantt: { start: 'c_s', end: 'c_e', show: true }, nodes })));
}

// 改め（レビュー 2026-12-11）: 印が無く開始日・終了日のセルの両方に値がある親は、逆さの日付でも独立（D1「両方あれば独立」— 保存の
// 書き直しで黙って消さない）。前は逆さ = 自動としていた（rev の期待を 'auto' → 'independent' に。バーは前と同じく出さない）
test('GPF-AC-1 core: the state of a parent — the mark (gantt.auto) means auto; no mark and both start / end cells filled means independent (also dates the wrong way round — no bar then); one date or no dates mean auto; a node without children has no state', () => {
    const m = gpf({
        mk: N('mk', null, ['c1'], 'marked, with dates', { columnValues: day('2026-01-01', '2026-01-02'), gantt: { auto: true, deps: [] } }),
        c1: N('c1', 'mk', [], 'c1', { columnValues: day('2026-12-03', '2026-12-04') }),
        ind: N('ind', null, ['c2'], 'both dates, no mark', { columnValues: { c_s: '2026-11-01', c_e: '2026-11-30T18:00' } }),
        c2: N('c2', 'ind', [], 'c2', { columnValues: day('2026-12-03', '2026-12-04') }),
        one: N('one', null, ['c3'], 'start only', { columnValues: { c_s: '2026-11-01' } }),
        c3: N('c3', 'one', [], 'c3', { columnValues: day('2026-12-03', '2026-12-04') }),
        none: N('none', null, ['c4'], 'no dates', {}),
        c4: N('c4', 'none', [], 'c4', { columnValues: day('2026-12-03', '2026-12-04') }),
        rev: N('rev', null, ['c5'], 'end before start', { columnValues: day('2026-11-09', '2026-11-01') }),
        c5: N('c5', 'rev', [], 'c5', {}),
        leaf: N('leaf', null, [], 'leaf with a mark', { columnValues: day('2026-12-01', '2026-12-02'), gantt: { auto: true } }),
    }, ['mk', 'ind', 'one', 'none', 'rev', 'leaf']);
    const cols = G.resolveColumns(m);
    const modes = G.parentModes(m, G.collectOwnDates(m, cols));
    expect({ ...modes }).toEqual({ mk: 'auto', ind: 'independent', one: 'auto', none: 'auto', rev: 'independent' });
    const spans = G.computeSpans(m, G.collectOwnDates(m, cols));
    expect(spans.mk).toEqual({ start: d('2026-12-03'), end: d('2026-12-04'), summary: true });
    expect(spans.ind).toEqual({ start: d('2026-11-01'), end: d('2026-11-30'), summary: true, independent: true, childSpan: { start: d('2026-12-03'), end: d('2026-12-04') } });
    expect(spans.one).toEqual({ start: d('2026-12-03'), end: d('2026-12-04'), summary: true });
    expect(spans.rev).toBeNull();   // 独立だが逆さの枠は描けない（バーなし）
    expect(spans.leaf).toEqual({ start: d('2026-12-01'), end: d('2026-12-02'), summary: false });
    // 画面（outliner-gantt.js）は正典（OutlinerModel.GanttCore）をそのまま使う（写しを作らない — L-20261027-mcp-mirror-drift）
    expect(G.parentModes).toBe(GC.parentModes);
    expect(G.parseDay).toBe(GC.parseDay);
    expect(G.resolveColumns).toBe(GC.resolveColumns);
});

test('GPF-AC-1 core: an auto parent spans its children — grandchildren, an independent child counted with both its frame and its own children, folded and done children; saving writes the mark and those dates into the parent\'s start / end cells', () => {
    const m = gpf({
        p: N('p', null, ['a', 'k', 'f'], 'Phase', {}),
        a: N('a', 'p', [], 'A', { columnValues: day('2026-12-05', '2026-12-06'), checked: true }),
        // 独立の子 k: 枠 12/08–12/10、その子 k1 は 12/12 まではみ出す → 自動の祖先 p の日付は 12/12 まで広がる
        k: N('k', 'p', ['k1'], 'K', { columnValues: day('2026-12-08', '2026-12-10') }),
        k1: N('k1', 'k', [], 'K1', { columnValues: day('2026-12-09', '2026-12-12') }),
        // 折りたたんだ子 f（その中の孫 f1 が一番早い）
        f: N('f', 'p', ['f1'], 'F', { collapsed: true }),
        f1: N('f1', 'f', [], 'F1', { columnValues: day('2026-12-01', '2026-12-02T09:00') }),
    }, ['p']);
    const spans = G.computeSpans(m, G.collectOwnDates(m, G.resolveColumns(m)));
    expect(spans.p).toEqual({ start: d('2026-12-01'), end: d('2026-12-12'), summary: true });
    expect(spans.k).toEqual({ start: d('2026-12-08'), end: d('2026-12-10'), summary: true, independent: true, childSpan: { start: d('2026-12-09'), end: d('2026-12-12') } });
    expect(spans.f).toEqual({ start: d('2026-12-01'), end: d('2026-12-02'), summary: true });
    const out = m.serialize();
    expect(out.nodes.p.gantt).toEqual({ auto: true });
    expect(out.nodes.p.columnValues).toEqual({ c_s: '2026-12-01', c_e: '2026-12-12T00:00' });   // 終了日は Date & Time の列
    expect(out.nodes.f.gantt).toEqual({ auto: true });
    expect(out.nodes.f.columnValues).toEqual({ c_s: '2026-12-01', c_e: '2026-12-02T00:00' });
    expect(out.nodes.k.gantt).toBeUndefined();                                                   // 独立の子はそのまま
    expect(out.nodes.k.columnValues).toEqual(day('2026-12-08', '2026-12-10'));
    expect(out.nodes.a).not.toHaveProperty('gantt');                                             // 葉には印を付けない
});

test('GPF-AC-1 core: when an auto parent\'s children have no dates its dates are empty and the mark stays; a parent left without children loses the mark and keeps its last dates; an unmarked parent with one date and no dated children is left as it is', () => {
    const m: any = gpf({
        p: N('p', null, ['a', 'b'], 'P', {}),
        a: N('a', 'p', [], 'A', { columnValues: day('2026-12-01', '2026-12-03') }),
        b: N('b', 'p', [], 'B', { columnValues: day('2026-12-02', '2026-12-05') }),
        q: N('q', null, ['q1'], 'Q (start only)', { columnValues: { c_s: '2026-10-01' } }),
        q1: N('q1', 'q', [], 'Q1', {}),
    }, ['p', 'q']);
    m.serialize();
    expect(m.nodes.p.gantt).toEqual({ auto: true });
    expect(m.nodes.p.columnValues).toEqual({ c_s: '2026-12-01', c_e: '2026-12-05T00:00' });
    // 子の日付を消す: 親の日付も空（自動のまま）
    m.nodes.a.columnValues = { c_s: '', c_e: '' };
    m.nodes.b.columnValues = { c_s: '', c_e: '' };
    let out = m.serialize();
    expect(out.nodes.p.gantt).toEqual({ auto: true });
    expect(out.nodes.p.columnValues).toEqual({ c_s: '', c_e: '' });
    // 子の日付を戻して保存 → 子を全部消す: 印を外し、最後の日付を自分の日付にする（消さない）
    m.nodes.a.columnValues = day('2026-12-01', '2026-12-03');
    m.nodes.b.columnValues = day('2026-12-02', '2026-12-05');
    m.serialize();
    m.removeNode('a');
    m.removeNode('b');
    out = m.serialize();
    expect(out.nodes.p).not.toHaveProperty('gantt');
    expect(out.nodes.p.columnValues).toEqual({ c_s: '2026-12-01', c_e: '2026-12-05T00:00' });
    expect(G.computeSpans(m, G.collectOwnDates(m, G.resolveColumns(m))).p).toEqual({ start: d('2026-12-01'), end: d('2026-12-05'), summary: false });
    // 印の無い親で片方の日付だけ・子に日付が無い: 保存しても触らない（自動だが書く値が無い）
    expect(out.nodes.q.columnValues).toEqual({ c_s: '2026-10-01' });
    expect(out.nodes.q).not.toHaveProperty('gantt');
    // ほかのキー（依存関係・次の版のキー）は印の付け外しで消えない
    const m2: any = gpf({
        r: N('r', null, ['r1'], 'R', { gantt: { deps: ['x'], later: 1 } }),
        r1: N('r1', 'r', [], 'R1', { columnValues: day('2026-12-01', '2026-12-01') }),
        x: N('x', null, [], 'X', {}),
    }, ['r', 'x']);
    expect(m2.serialize().nodes.r.gantt).toEqual({ deps: ['x'], later: 1, auto: true });
    m2.removeNode('r1');
    expect(m2.serialize().nodes.r.gantt).toEqual({ deps: ['x'], later: 1 });
});

test('GPF-AC-1 core: an independent parent keeps its own dates when children are added, moved or removed; its children\'s overflow (before, after, from a grandchild through an independent child) is counted once and its slack is not', () => {
    const m: any = gpf({
        p: N('p', null, ['a', 'k'], 'Phase', { columnValues: day('2026-12-05', '2026-12-20') }),
        a: N('a', 'p', [], 'A', { columnValues: day('2026-12-03', '2026-12-08') }),           // 2 日前にはみ出す
        k: N('k', 'p', ['k1'], 'K', { columnValues: day('2026-12-10', '2026-12-15') }),        // 独立の子
        k1: N('k1', 'k', [], 'K1', { columnValues: day('2026-12-14', '2026-12-23') }),         // 孫が p の枠から 3 日後ろへ
        s: N('s', null, ['s1'], 'Slack', { columnValues: day('2026-12-01', '2026-12-31') }),   // 余裕だけ（はみ出し無し）
        s1: N('s1', 's', [], 'S1', { columnValues: day('2026-12-10', '2026-12-11') }),
    }, ['p', 's']);
    let spans = G.computeSpans(m, G.collectOwnDates(m, G.resolveColumns(m)));
    expect(spans.p).toMatchObject({ start: d('2026-12-05'), end: d('2026-12-20'), independent: true, childSpan: { start: d('2026-12-03'), end: d('2026-12-23') } });
    expect(G.overflowDays(spans.p)).toBe(2 + 3);
    expect(G.overflowDays(spans.k)).toBe(8);          // k の枠 12/15 から k1 が 8 日後ろへ
    expect(G.overflowDays(spans.s)).toBe(0);          // 枠が子より長い = 知らせない
    // 子を足す・動かす・消すでは独立の親の日付は変わらない（保存しても）
    const c = m.addNode('p', 'k', 'New');
    c.columnValues = day('2027-01-10', '2027-01-12');
    m.nodes.a.columnValues = day('2026-11-01', '2026-11-02');
    m.removeNode('k');
    const out = m.serialize();
    expect(out.nodes.p.columnValues).toEqual(day('2026-12-05', '2026-12-20'));
    expect(out.nodes.p).not.toHaveProperty('gantt');
    spans = G.computeSpans(m, G.collectOwnDates(m, G.resolveColumns(m)));
    expect(spans.p).toMatchObject({ start: d('2026-12-05'), end: d('2026-12-20'), childSpan: { start: d('2026-11-01'), end: d('2027-01-12') } });
});

test('GPF-AC-1 core: the save-time rewrite is the same however often it runs, and an .out without auto parents — or without Gantt columns — is not changed by a single byte', () => {
    const nodes = {
        p: N('p', null, ['a'], 'P', {}),
        a: N('a', 'p', [], 'A', { columnValues: day('2026-12-01', '2026-12-03T10:30') }),
        q: N('q', null, ['b'], 'Q', { columnValues: day('2026-12-05', '2026-12-09') }),
        b: N('b', 'q', [], 'B', { columnValues: day('2026-12-06', '2026-12-07') }),
    };
    const m = gpf(nodes, ['p', 'q']);
    const once = JSON.stringify(m.serialize());
    expect(JSON.stringify(m.serialize())).toBe(once);
    const again = new OutlinerModel(JSON.parse(once));
    expect(JSON.stringify(again.serialize())).toBe(once);   // 読み直して保存しても同じ
    expect(GC.applyAutoParents(again)).toBe(false);
    // 自動の親の無い .out（独立の親と葉だけ）: nodes は 1 byte も変わらない
    const ind = gpf({ q: nodes.q, b: nodes.b }, ['q']);
    const before = JSON.stringify(ind.nodes);
    expect(GC.applyAutoParents(ind)).toBe(false);
    expect(JSON.stringify(ind.serialize().nodes)).toBe(before);
    // ガントの列を割り当てていない .out（日付の列があっても）: 親があっても何もしない
    const plain = new OutlinerModel(JSON.parse(JSON.stringify({ version: 1, rootIds: ['p'], columns: COLS, nodes: { p: nodes.p, a: nodes.a } })));
    const plainBefore = JSON.stringify(plain.nodes);
    expect(JSON.stringify(plain.serialize().nodes)).toBe(plainBefore);
    expect(plain.serialize().nodes.p).not.toHaveProperty('gantt');
});

test('GPF-AC-3 core: an independent predecessor starts its successor the day after its frame — its children running past the frame do not push the successor; making the frame longer does', () => {
    const m: any = gpf({
        p: N('p', null, ['a'], 'Phase', { columnValues: day('2026-12-01', '2026-12-10') }),
        a: N('a', 'p', [], 'A', { columnValues: day('2026-12-02', '2026-12-05') }),
        s: N('s', null, [], 'Next', { columnValues: day('2026-12-11', '2026-12-12'), gantt: { deps: ['p'] } }),
    }, ['p', 's']);
    const cols = G.resolveColumns(m);
    let dates = G.collectOwnDates(m, cols);
    const spans = G.computeSpans(m, dates);
    expect(G.earliestStart(m, spans, 's')).toBe(d('2026-12-11'));   // 枠の終わりの次の日
    // 子 a を枠の外（12/15 まで）へ伸ばしても、後ろ s は押さない（⚠ で知らせる）
    dates.a = span('2026-12-02', '2026-12-15');
    expect(G.pushSuccessors(m, dates, ['a'])).toEqual([]);
    expect(dates.s).toEqual(span('2026-12-11', '2026-12-12'));
    // 枠の終わりを延ばす（端のドラッグ・⚠ の「広げる」・表で打つ）と押す
    dates = G.collectOwnDates(m, cols);
    dates.p = span('2026-12-01', '2026-12-15');
    expect(G.pushSuccessors(m, dates, ['p'])).toEqual(['s']);
    expect(dates.s).toEqual(span('2026-12-16', '2026-12-17'));
    // 表で打ったときも同じ（pushAfterDateEdit）
    m.nodes.p.columnValues.c_e = '2026-12-13';
    expect(G.pushAfterDateEdit(m, 'p', 'c_e').ids).toEqual(['s']);
    expect(m.nodes.s.columnValues).toEqual({ c_s: '2026-12-14', c_e: '2026-12-15T00:00' });
    // 自動の親は今までどおり: 子が伸びると後ろを押す
    const m2 = gpf({
        p: N('p', null, ['a'], 'Phase', {}),
        a: N('a', 'p', [], 'A', { columnValues: day('2026-12-02', '2026-12-05') }),
        s: N('s', null, [], 'Next', { columnValues: day('2026-12-06', '2026-12-07'), gantt: { deps: ['p'] } }),
    }, ['p', 's']);
    const d2 = G.collectOwnDates(m2, G.resolveColumns(m2));
    d2.a = span('2026-12-02', '2026-12-08');
    expect(G.pushSuccessors(m2, d2, ['a'])).toEqual(['s']);
    expect(d2.s).toEqual(span('2026-12-09', '2026-12-10'));
});

test('GPF-AC-3 core: an independent successor that is pushed moves its frame and every dated descendant (an independent child\'s frame too) by the same days; an auto child is not written; links between a parent and its child or in a circle are still not used', () => {
    const m: any = gpf({
        z: N('z', null, [], 'Z', { columnValues: day('2026-12-01', '2026-12-05') }),
        p: N('p', null, ['a', 'k', 'u'], 'Phase', { columnValues: day('2026-12-06', '2026-12-20'), gantt: { deps: ['z'] } }),
        a: N('a', 'p', [], 'A', { columnValues: day('2026-12-04', '2026-12-08') }),            // 枠より前へはみ出している子も一緒に
        k: N('k', 'p', ['k1'], 'K', { columnValues: day('2026-12-10', '2026-12-12') }),
        k1: N('k1', 'k', [], 'K1', { columnValues: day('2026-12-11', '2026-12-13') }),
        u: N('u', 'p', ['u1'], 'U (auto)', { columnValues: day('2026-01-01', '2026-01-02'), gantt: { auto: true } }),
        u1: N('u1', 'u', [], 'U1', { columnValues: day('2026-12-14', '2026-12-15') }),
        f: N('f', null, [], 'family link (unused)', { columnValues: day('2026-12-01', '2026-12-01') }),
    }, ['z', 'p', 'f']);
    m.nodes.a.gantt = { deps: ['p'] };   // 親 → 子のつながり: 使わない（family）
    const dates = G.collectOwnDates(m, G.resolveColumns(m));
    dates.z = span('2026-12-01', '2026-12-08');   // z を 3 日延ばす → p は 12/09 から（+3）
    const moved = G.pushSuccessors(m, dates, ['z']).sort();
    expect(moved).toEqual(['a', 'k', 'k1', 'p', 'u1']);
    expect(dates.p).toEqual(span('2026-12-09', '2026-12-23'));
    expect(dates.a).toEqual(span('2026-12-07', '2026-12-11'));
    expect(dates.k).toEqual(span('2026-12-13', '2026-12-15'));
    expect(dates.k1).toEqual(span('2026-12-14', '2026-12-16'));
    expect(dates.u1).toEqual(span('2026-12-17', '2026-12-18'));
    expect(dates.u).toEqual(span('2026-01-01', '2026-01-02'));   // 自動の子の自分の値は書かない（保存のときに子から）
    expect(G.analyzeLinks(m).links.find((L: any) => L.from === 'p' && L.to === 'a').invalid).toBe('family');
});

test('GPF-AC-3 core: moving a group (a parent with its children) never goes before a predecessor outside the group (also one of an ancestor); links inside the group move with it', () => {
    const m: any = gpf({
        x: N('x', null, [], 'X (outside)', { columnValues: day('2026-12-01', '2026-12-04') }),
        r: N('r', null, ['p'], 'Root', { gantt: { deps: ['w'] } }),
        w: N('w', null, [], 'W (outside, before the root)', { columnValues: day('2026-12-01', '2026-12-02') }),
        p: N('p', 'r', ['a', 'b'], 'Phase', {}),
        a: N('a', 'p', [], 'A', { columnValues: day('2026-12-08', '2026-12-09') }),
        b: N('b', 'p', [], 'B', { columnValues: day('2026-12-10', '2026-12-12'), gantt: { deps: ['x', 'a'] } }),
    }, ['x', 'w', 'r']);
    const dates = G.collectOwnDates(m, G.resolveColumns(m));
    const spans = G.computeSpans(m, dates);
    const items = G.groupItems(m, 'p', spans);
    expect(items.sort()).toEqual(['a', 'b']);   // 自動の親 p 自身は入れない（子が動けばついてくる）
    // b は外の x（12/04 まで）を待つ: b は 12/05 より前へ行けない → まとまりは -5 日まで。中の a → b は一緒に動く
    expect(G.groupMinDelta(m, spans, 'p', items)).toBe(d('2026-12-05') - d('2026-12-10'));
    // 祖先 r の前のタスク w（12/02 まで）: a（12/08 から）は 12/03 より前へ行けない → -5 日。強いほう（大きいほう）が効く
    m.nodes.w.columnValues = day('2026-12-01', '2026-12-06');
    const spans2 = G.computeSpans(m, G.collectOwnDates(m, G.resolveColumns(m)));
    expect(G.groupMinDelta(m, spans2, 'p', items)).toBe(d('2026-12-07') - d('2026-12-08'));
    // いちばん近い独立の祖先の枠（吸い付く先・行の薄い帯）
    m.nodes.r.columnValues = day('2026-12-07', '2026-12-31');
    const spans3 = G.computeSpans(m, G.collectOwnDates(m, G.resolveColumns(m)));
    expect(G.nearestFrame(m, spans3, 'a')).toEqual({ id: 'r', start: d('2026-12-07'), end: d('2026-12-31') });
    expect(G.nearestFrame(m, spans3, 'r')).toBeNull();
});

// ─── レビューの指摘への回帰（2026-12-11） ───────────────────────────────

test('GPF-AC-1 core: an unmarked parent whose start / end cells are both filled but cannot be drawn (the wrong way round, an unreadable form) is independent — saving never overwrites them with its children\'s dates or marks it, it has no bar (like such a leaf), and the table / MCP show its own values', () => {
    const m: any = gpf({
        rev: N('rev', null, ['r1'], 'reversed', { columnValues: day('2026-12-10', '2026-12-05') }),
        r1: N('r1', 'rev', [], 'R1', { columnValues: day('2026-12-01', '2026-12-03') }),
        odd: N('odd', null, ['o1'], 'unreadable', { columnValues: { c_s: '2026-12-01T10:00:30', c_e: '2026-12-09' } }),
        o1: N('o1', 'odd', [], 'O1', { columnValues: day('2026-12-02', '2026-12-04') }),
        half: N('half', null, ['h1'], 'one date + blank', { columnValues: { c_s: '2026-11-01', c_e: '  ' } }),
        h1: N('h1', 'half', [], 'H1', { columnValues: day('2026-12-02', '2026-12-04') }),
    }, ['rev', 'odd', 'half']);
    const modes = G.parentModes(m, G.collectOwnDates(m, G.resolveColumns(m)));
    expect({ ...modes }).toEqual({ rev: 'independent', odd: 'independent', half: 'auto' });   // 空白だけのセルは「無い」
    const spans = G.computeSpans(m, G.collectOwnDates(m, G.resolveColumns(m)));
    expect(spans.rev).toBeNull();
    expect(spans.odd).toBeNull();
    expect(spans.r1).toEqual({ start: d('2026-12-01'), end: d('2026-12-03'), summary: false });   // 子のバーはそのまま
    const out = m.serialize();
    expect(out.nodes.rev.columnValues).toEqual(day('2026-12-10', '2026-12-05'));
    expect(out.nodes.rev).not.toHaveProperty('gantt');
    expect(out.nodes.odd.columnValues).toEqual({ c_s: '2026-12-01T10:00:30', c_e: '2026-12-09' });
    expect(out.nodes.odd).not.toHaveProperty('gantt');
    expect(out.nodes.half.gantt).toEqual({ auto: true });                                         // 片方だけ = 自動（子から）
    expect(out.nodes.half.columnValues).toEqual({ c_s: '2026-12-02', c_e: '2026-12-04T00:00' });
    // 表のセル・MCP（fractal_get）に出す値も同じ正典: 独立の親は自分の値
    const view = GC.viewOf(m);
    expect(GC.parentDates(m, view, 'odd')).toEqual({ start: '2026-12-01T10:00:30', end: '2026-12-09', mode: 'independent', computed: false });
    expect(GC.parentDates(m, view, 'half')).toEqual({ start: '2026-12-02', end: '2026-12-04T00:00', mode: 'auto', computed: true });
    expect(GC.parentDates(m, view, 'r1')).toBeNull();
});

test('GPF-AC-1 core: the 3-way merge (S3 sync / a change from outside / the host\'s check before saving) does not treat what saving wrote (an auto parent\'s dates, a mark removed because the children were gone) as a user\'s edit — a parent made independent on one side keeps that side\'s frame; a parent whose last child was removed on one side while the other added a child stays auto', () => {
    const plan = (nodes: Record<string, any>, rootIds: string[]) => ({ version: 1, rootIds, columns: COLS, gantt: { start: 'c_s', end: 'c_e', show: true }, nodes });
    const clone = (x: any) => JSON.parse(JSON.stringify(x));
    // (a) base: 自動の親 p（12/01–12/05）。theirs: p の端をドラッグして独立（印を外して 12/01–12/20）。ours: 子 b を動かして保存（p は印の
    //     まま子から 12/01–12/09 に書き直し）
    const base = plan({
        p: N('p', null, ['a', 'b'], 'P', { columnValues: day('2026-12-01', '2026-12-05'), gantt: { auto: true } }),
        a: N('a', 'p', [], 'A', { columnValues: day('2026-12-01', '2026-12-03') }),
        b: N('b', 'p', [], 'B', { columnValues: day('2026-12-04', '2026-12-05') }),
    }, ['p']);
    const ours = clone(base);
    ours.nodes.b.columnValues = day('2026-12-04', '2026-12-09');
    ours.nodes.p.columnValues = day('2026-12-01', '2026-12-09');
    const theirs = clone(base);
    delete theirs.nodes.p.gantt;
    theirs.nodes.p.columnValues = day('2026-12-01', '2026-12-20');
    for (const [o, t] of [[ours, theirs], [theirs, ours]]) {
        const merged = EM.mergeOutData(clone(base), clone(o), clone(t)).data;
        expect(merged.nodes.p).not.toHaveProperty('gantt');
        expect(merged.nodes.p.columnValues).toEqual(day('2026-12-01', '2026-12-20'));   // ユーザーが決めた枠（子から計算した 12/09 ではない）
        expect(merged.nodes.b.columnValues).toEqual(day('2026-12-04', '2026-12-09'));   // 子を動かしたのも残る
    }
    // (b) base: 自動の親 q（子 a1）。ours: 最後の子 a1 を消して保存（印を外し、最後の日付を残す）。theirs（MCP の add）: q に子 c1 を足して保存
    const base2 = plan({
        q: N('q', null, ['a1'], 'Q', { columnValues: day('2026-12-01', '2026-12-03'), gantt: { auto: true } }),
        a1: N('a1', 'q', [], 'A1', { columnValues: day('2026-12-01', '2026-12-03') }),
    }, ['q']);
    const ours2 = clone(base2);
    delete ours2.nodes.a1;
    ours2.nodes.q.children = [];
    delete ours2.nodes.q.gantt;
    const theirs2 = clone(base2);
    theirs2.nodes.c1 = N('c1', 'q', [], 'C1', { columnValues: day('2026-12-10', '2026-12-12') });
    theirs2.nodes.q.children = ['a1', 'c1'];
    theirs2.nodes.q.columnValues = day('2026-12-01', '2026-12-12');
    for (const [o, t] of [[ours2, theirs2], [theirs2, ours2]]) {
        const merged = EM.mergeOutData(clone(base2), clone(o), clone(t)).data;
        expect(merged.nodes.q.children).toEqual(['c1']);
        expect(merged.nodes.q.gantt).toEqual({ auto: true });                           // 黙って独立（📌）にならない
        const saved = new OutlinerModel(merged).serialize();
        expect(saved.nodes.q.columnValues).toEqual({ c_s: '2026-12-10', c_e: '2026-12-12T00:00' });   // 次の保存で子から
    }
    // ガントの列の割り当ての無い .out は今までと同じ 3-way（同じ値を両側が別に変えたら ours — 照合は何もしない）
    const plain = clone(base); delete plain.gantt;
    const po = clone(ours); delete po.gantt;
    const pt = clone(theirs); delete pt.gantt;
    const pm = EM.mergeOutData(clone(plain), po, pt).data;
    expect(pm.nodes.p.columnValues).toEqual(day('2026-12-01', '2026-12-09'));
    expect(GC.reconcileMerged(pm, po.nodes, pt.nodes)).toBe(false);
});

test('GPF-AC-1 core: the save-time rewrite walks the tree without recursion — a 20,000-level chain is saved (serialize) and its auto parents get their dates', () => {
    const nodes: Record<string, any> = {};
    const DEPTH = 20000;
    for (let i = 0; i < DEPTH; i++) {
        const id = 'n' + i;
        nodes[id] = N(id, i ? 'n' + (i - 1) : null, i < DEPTH - 1 ? ['n' + (i + 1)] : [], id, i === DEPTH - 1 ? { columnValues: day('2026-12-01', '2026-12-02') } : {});
    }
    const m: any = gpf(nodes, ['n0']);
    const out = m.serialize();
    expect(out.nodes.n0.gantt).toEqual({ auto: true });
    expect(out.nodes.n0.columnValues).toEqual({ c_s: '2026-12-01', c_e: '2026-12-02T00:00' });
    expect(out.nodes['n' + (DEPTH - 2)].columnValues).toEqual({ c_s: '2026-12-01', c_e: '2026-12-02T00:00' });
    expect(GC.applyAutoParents(m)).toBe(false);   // もう一度回しても同じ
});

test('GPF-AC-3 core: a predecessor of an independent parent binds only its frame — a child already running before the frame is not compared with it, so moving the group by a day moves it by that day (not by the overflow), and the child can be dragged before the frame (⚠ tells); a predecessor of an auto ancestor still binds; a task already before its own predecessor is not forced to jump', () => {
    const m: any = gpf({
        x: N('x', null, [], 'X', { columnValues: day('2026-12-01', '2026-12-09') }),
        r: N('r', null, ['c'], 'R (independent)', { columnValues: day('2026-12-10', '2026-12-20'), gantt: { deps: ['x'] } }),
        c: N('c', 'r', [], 'C (runs before the frame)', { columnValues: day('2026-12-07', '2026-12-12') }),
    }, ['x', 'r']);
    const spans = G.computeSpans(m, G.collectOwnDates(m, G.resolveColumns(m)));
    const items = G.groupItems(m, 'r', spans);
    expect(items.sort()).toEqual(['c', 'r']);
    expect(G.groupMinDelta(m, spans, 'r', items)).toBe(0);   // 枠（12/10 から）は x（12/09 まで）の後ろ: +1 日はそのまま +1、前へは動かない
    expect(G.earliestStart(m, spans, 'c')).toBeNull();      // 子は x と比べない（枠だけが待つ）
    expect(G.earliestStart(m, spans, 'r')).toBe(d('2026-12-10'));
    // 自動の祖先の前のタスクは子孫を縛る（自動の親のバーは子の最初〜最後）
    const m2: any = gpf({
        w: N('w', null, [], 'W', { columnValues: day('2026-12-01', '2026-12-04') }),
        p: N('p', null, ['a'], 'P (auto)', { gantt: { deps: ['w'] } }),
        a: N('a', 'p', [], 'A', { columnValues: day('2026-12-06', '2026-12-08') }),
    }, ['w', 'p']);
    const s2 = G.computeSpans(m2, G.collectOwnDates(m2, G.resolveColumns(m2)));
    expect(G.earliestStart(m2, s2, 'a')).toBe(d('2026-12-05'));
    expect(G.groupMinDelta(m2, s2, 'p', G.groupItems(m2, 'p', s2))).toBe(-1);
    // もう前のタスクに食い込んでいる子（a が w の終わりより前）: まとまりを動かしても前へ飛ばさない（0 — 今より悪くしない）
    m2.nodes.a.columnValues = day('2026-12-02', '2026-12-08');
    const s3 = G.computeSpans(m2, G.collectOwnDates(m2, G.resolveColumns(m2)));
    expect(G.groupMinDelta(m2, s3, 'p', G.groupItems(m2, 'p', s3))).toBe(0);
});
