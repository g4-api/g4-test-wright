'use strict';

/*
 * Mock backend data + simulators for G4 Test Wright.
 *
 * Everything here is a placeholder that mimics what a real pytest integration
 * would return. The main-process handlers call these functions, so swapping in
 * the real implementation later means replacing this one module — the IPC
 * contract and the renderer stay untouched.
 */

// --- Test catalog: ~24 tests across 7 files and 9 marks (+ a few unmarked) ---
const CATALOG = [
    // tests/test_login.py
    mk('tests/test_login.py', 'test_valid_login', 12, ['smoke', 'login']),
    mk('tests/test_login.py', 'test_invalid_login', 28, ['login', 'negative']),
    mk('tests/test_login.py', 'test_logout', 41, ['login']),
    mk('tests/test_login.py', 'test_session_timeout', 57, ['login', 'slow']),

    // tests/test_api.py
    mk('tests/test_api.py', 'test_create_user', 18, ['api', 'regression']),
    mk('tests/test_api.py', 'test_get_user', 33, ['api', 'smoke']),
    mk('tests/test_api.py', 'test_delete_user', 49, ['api', 'destructive']),
    mk('tests/test_api.py', 'test_list_users_pagination', 64, ['api', 'db']),

    // tests/test_checkout.py
    mk('tests/test_checkout.py', 'test_checkout_flow', 18, ['e2e', 'smoke']),
    mk('tests/test_checkout.py', 'test_checkout_empty_cart', 35, ['e2e', 'negative']),
    mk('tests/test_checkout.py', 'test_checkout_slow_network', 52, ['e2e', 'slow']),

    // tests/test_users.py
    mk('tests/test_users.py', 'test_user_profile_update', 14, ['api', 'regression']),
    mk('tests/test_users.py', 'test_user_db_constraints', 30, ['db', 'regression']),
    mk('tests/test_users.py', 'test_user_soft_delete', 46, ['db', 'destructive']),

    // tests/test_search.py
    mk('tests/test_search.py', 'test_search_basic', 11, ['smoke', 'search']),
    mk('tests/test_search.py', 'test_search_filters', 27, ['regression', 'search']),
    mk('tests/test_search.py', 'test_search_large_index', 44, ['slow', 'search']),

    // tests/test_payments.py
    mk('tests/test_payments.py', 'test_payment_success', 16, ['e2e', 'smoke']),
    mk('tests/test_payments.py', 'test_payment_declined', 32, ['e2e', 'negative']),
    mk('tests/test_payments.py', 'test_refund_flow', 48, ['api', 'destructive']),

    // tests/test_admin.py
    mk('tests/test_admin.py', 'test_admin_login', 13, ['login', 'regression']),
    mk('tests/test_admin.py', 'test_admin_audit_log', 29, ['regression']),

    // unmarked tests (land in the "unmarked" group)
    mk('tests/test_smoke_misc.py', 'test_homepage_loads', 9, []),
    mk('tests/test_smoke_misc.py', 'test_healthcheck', 21, [])
];

function mk(file, name, line, marks) {
    return { id: `${file}::${name}`, name, file, line, marks, status: 'not-run' };
}

/* ===== Discovery: filter the catalog by a pytest-style expression ===== */

// Returns clones (so callers can mutate status freely). Empty expression = all.
function discover(expression) {
    const expr = (expression || '').trim();
    const tests = expr
        ? CATALOG.filter((t) => evalExpression(expr, t))
        : CATALOG.slice();
    return tests.map((t) => ({ ...t, marks: [...t.marks] }));
}

// Tiny boolean evaluator supporting and / or / not and parentheses.
// A bare term matches if it equals one of the test's marks or is a substring
// of its name or file (case-insensitive) — close enough to pytest -k/-m feel.
function evalExpression(expr, test) {
    const tokens = tokenize(expr);
    if (tokens.length === 0) return true;
    try {
        const parser = new Parser(tokens, test);
        const result = parser.parseOr();
        return parser.done() ? !!result : termMatches(expr, test);
    } catch {
        // On any parse hiccup, fall back to a plain substring match.
        return termMatches(expr, test);
    }
}

function tokenize(expr) {
    const out = [];
    const re = /\(|\)|[^\s()]+/g;
    let m;
    while ((m = re.exec(expr)) !== null) out.push(m[0]);
    return out;
}

class Parser {
    constructor(tokens, test) {
        this.tokens = tokens;
        this.test = test;
        this.pos = 0;
    }
    peek() { return this.tokens[this.pos]; }
    next() { return this.tokens[this.pos++]; }
    done() { return this.pos >= this.tokens.length; }

    parseOr() {
        let value = this.parseAnd();
        while (lower(this.peek()) === 'or') {
            this.next();
            value = this.parseAnd() || value;
        }
        return value;
    }
    parseAnd() {
        let value = this.parseNot();
        while (lower(this.peek()) === 'and') {
            this.next();
            value = this.parseNot() && value;
        }
        return value;
    }
    parseNot() {
        if (lower(this.peek()) === 'not') {
            this.next();
            return !this.parseNot();
        }
        return this.parseTerm();
    }
    parseTerm() {
        const tok = this.next();
        if (tok === '(') {
            const value = this.parseOr();
            if (this.peek() === ')') this.next();
            return value;
        }
        return termMatches(tok, this.test);
    }
}

function lower(s) { return (s || '').toLowerCase(); }

function termMatches(term, test) {
    const t = lower(term);
    if (!t) return true;
    if (test.marks.some((m) => m.toLowerCase() === t)) return true;
    return test.name.toLowerCase().includes(t) || test.file.toLowerCase().includes(t);
}

/* ===== Run simulation: weighted-random outcomes per run ===== */

const FAILURE_TEMPLATES = [
    { call: '>       assert response.status_code == 200',
      detail: 'E       assert 500 == 200', error: 'AssertionError' },
    { call: '>       assert user.is_active is True',
      detail: 'E       assert False is True', error: 'AssertionError' },
    { call: ">       assert 'token' in payload",
      detail: "E       KeyError: 'token'", error: 'KeyError' },
    { call: '>       assert result == expected',
      detail: "E       assert ['a', 'b'] == ['a', 'b', 'c']\nE         Right contains one more item: 'c'",
      error: 'AssertionError' },
    { call: '>       resp = client.get(url, timeout=2)',
      detail: 'E       requests.exceptions.ConnectTimeout: timed out', error: 'ConnectTimeout' }
];

// Roll a verdict for each id: ~80% passed, ~12% failed, ~8% skipped.
function runResults(ids) {
    return (ids || []).map((id) => {
        // Deliberately slow test (~5-6s) so the running animation is observable.
        if (id.includes('test_checkout_slow_network')) {
            return {
                id,
                status: 'passed',
                duration: Math.round((5 + Math.random()) * 100) / 100,
                failure: null
            };
        }

        const roll = Math.random();
        let status = 'passed';
        if (roll > 0.92) status = 'skipped';
        else if (roll > 0.80) status = 'failed';

        const duration = Math.round((0.02 + Math.random() * 1.18) * 100) / 100;
        const failure = status === 'failed'
            ? pick(FAILURE_TEMPLATES)
            : null;
        return { id, status, duration, failure };
    });
}

function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

module.exports = { CATALOG, discover, runResults };
