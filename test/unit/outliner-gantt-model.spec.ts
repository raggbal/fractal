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
 * GT-AC-2 バーの範囲: 親は子の最初〜最後（孫まで）、それ以外は自分の日付。片方だけ・逆さの日付はバーを出さない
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

test('GT-AC-2 core: bar spans — a parent from its children (all levels), else its own dates; one date only / end before start = no bar', () => {
    const data = {
        rootIds: ['p', 'x', 'y', 'z', 'q'], columns: COLS, gantt: { start: 'c_s', end: 'c_e' },
        nodes: {
            p: N('p', null, ['a', 'k'], 'P', { columnValues: { c_s: '2026-01-01', c_e: '2026-01-02' } }),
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
    expect(spans.q).toEqual({ start: d('2026-12-20'), end: d('2026-12-21'), summary: false }); // 日付のある子が無い親は自分の日付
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

test('GT-AC-2 core: pushing a successor that is a parent bar moves its dated children only — the parent\'s own (hidden) dates are not rewritten', () => {
    const m = new OutlinerModel({
        rootIds: ['z', 'p'], columns: COLS, gantt: GCOLS,
        nodes: {
            z: N('z', null, [], 'Z', { columnValues: day('2026-12-01', '2026-12-03') }),
            p: N('p', null, ['a'], 'P', { columnValues: day('2026-11-01', '2026-11-02'), gantt: { deps: ['z'] } }),
            a: N('a', 'p', [], 'A', { columnValues: day('2026-12-04', '2026-12-05') }),
        },
    });
    const dates = G.collectOwnDates(m, G.resolveColumns(m));
    dates.z = span('2026-12-04', '2026-12-06');   // z を +3 日
    expect(G.pushSuccessors(m, dates, ['z'])).toEqual(['a']);
    expect(dates.a).toEqual(span('2026-12-07', '2026-12-08'));
    expect(dates.p).toEqual(span('2026-11-01', '2026-11-02'));
    // Database Mode で z の終了日を打ち直したときも同じ計算（pushAfterDateEdit — 列に書く）
    const m2: any = new OutlinerModel(JSON.parse(JSON.stringify(m.serialize())));
    m2.nodes.z.columnValues.c_e = '2026-12-06';
    const r = G.pushAfterDateEdit(m2, 'z', 'c_e');
    expect(r).toEqual({ ids: ['a'], start: 'c_s', end: 'c_e' });
    expect(m2.nodes.a.columnValues).toEqual({ c_s: '2026-12-07', c_e: '2026-12-08T00:00' }); // 終了日は Date & Time の列
    expect(m2.nodes.p.columnValues).toEqual({ c_s: '2026-11-01', c_e: '2026-11-02' });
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
