// What the factory makes of a condition of GitHub Actions: design decision 2 of gate-ci-secrets.
import { describe, expect, test } from 'bun:test';
import { begins, bool, type Known, meets, NULL, OBJECT, text, UNKNOWN, type Value } from '../src/ci/condition.ts';

const VALUES: Record<string, Value> = {
  ref: begins('refs/heads/wozka/'), ref_name: begins('wozka/'), head_ref: text(''), event_name: text('push'), 'event.action': NULL, 'event.number': { kind: 'number', number: 7 }, 'event.pull_request': OBJECT, 'event.draft': bool(false),
};
const met = (condition: unknown, skipped = false): Known => meets(condition, { github: path => VALUES[path] ?? UNKNOWN, skipped });

describe('what is known', () => {
  test.each<[string, Known]>([
    // Values.
    ['true', 'yes'], ['false', 'no'], ['null', 'no'], ["''", 'no'], ["'false'", 'yes'], ['0', 'no'], ['0x0', 'no'], ['1.5', 'yes'], ['github', 'yes'], ['github.event.pull_request', 'yes'],
    // `!`, `&&`, `||` and brackets.
    ['!true', 'no'], ['!!true', 'yes'], ['true && false', 'no'], ['true && true', 'yes'], ['false || true', 'yes'], ['false || false', 'no'], ['true || false && false', 'yes'], ['(true || false) && false', 'no'], ['!(true && false)', 'yes'],
    // `==` and `!=`: texts in any case, and values of different kinds as numbers.
    ["github.event_name == 'PUSH'", 'yes'], ["github.event_name != 'push'", 'no'], ["github.event.action == ''", 'yes'], ["github.event.action == 'labeled'", 'no'], ["1 == '1'", 'yes'], ["true == '1'", 'yes'], ["true == 'true'", 'no'], ['null == null', 'yes'], ['github.event.draft == false', 'yes'],
    // A text of which the start is known.
    ["github.ref == 'refs/heads/main'", 'no'], ["github.ref != 'refs/heads/main'", 'yes'], ["github.ref_name == 'wozka/12-cart'", 'unknown'], ["github.ref_name == 'Wozka/12-cart'", 'unknown'], ['github.ref_name == github.ref', 'no'], ['github.ref_name == github.ref_name', 'unknown'], ['github.ref_name == 1', 'unknown'], ['github.ref_name', 'yes'],
    // Functions.
    ["startsWith(github.ref_name, 'wozka/')", 'yes'], ["StartsWith(github.ref_name, 'WOZ')", 'yes'], ["startsWith(github.ref_name, 'wozka/12')", 'unknown'], ["startsWith(github.ref, 'refs/tags/')", 'no'], ["startsWith(github.event.action, 'x')", 'no'],
    ["endsWith(github.event_name, 'sh')", 'yes'], ["endsWith(github.event_name, 'x')", 'no'], ["endsWith(github.ref_name, 'cart')", 'unknown'], ["contains(github.ref_name, 'ozk')", 'yes'], ["contains(github.ref_name, 'cart')", 'unknown'], ["contains(github.event_name, 'x')", 'no'], ["contains('push, pull', github.event_name)", 'yes'], ["contains('main', github.ref_name)", 'unknown'], ['contains(true, true)', 'yes'], ["contains(github.event.number, '7')", 'yes'],
    // The value of a side, and not only whether it counts as true.
    ["startsWith(github.head_ref || github.ref_name, 'wozka/')", 'yes'], ["(github.event_name && 'x') == 'x'", 'yes'],
    // The other way to write a name.
    ["github['event_name'] == 'push'", 'yes'], ["GitHub.Event_Name == 'push'", 'yes'], ["'it''s' == 'IT''S'", 'yes'],
    ['always()', 'yes'], ["always() && github.ref == 'refs/heads/main'", 'no'],
  ])('%s: %s', (condition, expected) => {
    expect(met(condition)).toBe(expected);
    expect(met(`\${{ ${condition} }}`)).toBe(expected);
  });

  test('without a condition, and with one that is no text', () => {
    expect([met(undefined), met(null), met(true), met(false), met(7), met(['x'])]).toEqual(['yes', 'yes', 'yes', 'no', 'unknown', 'unknown']);
  });
});

describe('what is not known is never no', () => {
  test.each<[string, Known]>([
    ['github.actor', 'unknown'], ['vars.CI', 'unknown'], ["needs.changes.outputs.src == 'true'", 'unknown'], ["contains(github.event.pull_request.labels.*.name, 'ci-ok')", 'unknown'], ["contains(fromJSON('[1]'), 1)", 'unknown'], ["fromJSON('{}').name", 'unknown'], ['format(1, 2)', 'unknown'], ['github[github.actor]', 'unknown'], ['1 < 2', 'unknown'], ['github.event.pull_request == 1', 'unknown'],
    // Unknown on either side.
    ['github.actor && false', 'no'], ['false && github.actor', 'no'], ['github.actor && true', 'unknown'], ['true && github.actor', 'unknown'], ['github.actor || true', 'yes'], ['true || github.actor', 'yes'], ['github.actor || false', 'unknown'], ['false || github.actor', 'unknown'], ['!github.actor', 'unknown'], ['!(github.actor && false)', 'yes'], ["(github.actor && 'x') == 'x'", 'unknown'], ["(github.actor || 'x') == 'x'", 'unknown'],
    ['failure()', 'unknown'], ['cancelled()', 'unknown'], ['!cancelled()', 'unknown'], ['success()', 'unknown'], ['!success()', 'unknown'],
  ])('%s: %s', (condition, expected) => expect(met(condition)).toBe(expected));

  test('one that cannot be read', () => {
    const broken = ['', '   ', '&&', 'true &&', '(true', 'true)', 'true true', "'open", 'github.', 'github..ref', 'github[', 'startsWith(', 'a ? b : c', '"x"', '1x', 'github.ref = 1', 'startsWith(github.ref,)'];
    for (const condition of broken) expect([condition, met(condition)]).toEqual([condition, 'unknown']);
    expect(met('('.repeat(200_000))).toBe('unknown');
    expect(met(`${'!'.repeat(200_000)}true`)).toBe('unknown');
  });

  // GitHub makes a text of the whole then, and a text counts as true: `${{ false }} && x` runs the job.
  test('text around ${{ }}, also a line break, or a second one', () => {
    for (const condition of ['${{ false }} && true', '!${{ true }}', '${{ false }}\n', ' ${{ false }}', '${{ false }}${{ false }}', '${{ false', "'${{ false }}' == 'x'"]) expect([condition, met(condition)]).toEqual([condition, 'unknown']);
    expect(met('${{ false }}')).toBe('no');
  });
});

test('after a job that was skipped: only a condition with a function of status can still be met', () => {
  expect(['true', undefined, true, "github.event_name == 'push'", 'vars.CI', 'success()'].map(condition => met(condition, true))).toEqual(['no', 'no', 'no', 'no', 'no', 'no']);
  expect(['always()', '!cancelled()', 'failure()', '!success()', "always() && github.ref == 'refs/heads/main'", '('].map(condition => met(condition, true))).toEqual(['yes', 'unknown', 'unknown', 'yes', 'no', 'unknown']);
});
