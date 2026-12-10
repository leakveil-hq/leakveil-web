/**
 * LeakVeil Web - detector tests (no dependencies).
 *
 * Extracts the real detector functions (luhnValid, ipv4Valid, escapeRe,
 * fakeValue, buildPatterns) out of ../content.js by source slicing, so the
 * tested patterns can never drift from the shipped ones.
 *
 * Run: node tests/detectors.test.mjs
 */
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../content.js", import.meta.url), "utf8");

/** Slice a top-level `function name(...) { ... }` block out of the source. */
function extractFn(name) {
    const start = src.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`${name} not found in content.js - layout changed?`);
    const braceStart = src.indexOf("{", start);
    let depth = 0;
    let i = braceStart;
    for (; i < src.length; i++) {
        const ch = src[i];
        if (ch === "{") depth++;
        else if (ch === "}") {
            depth--;
            if (depth === 0) break;
        }
    }
    if (depth !== 0) throw new Error(`unbalanced braces extracting ${name}`);
    return src.slice(start, i + 1);
}
function extractStmt(name) {
    const start = src.indexOf(`const ${name} =`);
    if (start < 0) throw new Error(`${name} not found in content.js`);
    const end = src.indexOf(";", start);
    if (end < 0) throw new Error(`${name} terminating ; not found`);
    return src.slice(start, end + 1);
}

const harness = `
${extractStmt("MAX_CUSTOM_WORDS")}
${extractStmt("MAX_CUSTOM_WORD_LEN")}
${extractFn("normalizeDigits")}
${extractFn("prepareScanText")}
${extractFn("luhnValid")}
${extractFn("ipv4Valid")}
${extractFn("ipv6Valid")}
${extractFn("escapeRe")}
const fakeCache = new Map();
let fakeEmailCounter = 1;
let fakePhoneCounter = 1;
let fakeIpCounter = 1;
${extractFn("clearFakeCache")}
${extractFn("fakeValue")}
${extractFn("buildPatterns")}
let patterns = [];
${extractFn("findHits")}
return {
    normalizeDigits,
    prepareScanText,
    luhnValid,
    ipv4Valid,
    ipv6Valid,
    escapeRe,
    clearFakeCache,
    fakeValue,
    buildPatterns,
    findHits,
    setPatterns: (p) => { patterns = p; },
    getFakeCacheSize: () => fakeCache.size,
};
`;
const { normalizeDigits, prepareScanText, luhnValid, ipv4Valid, ipv6Valid, clearFakeCache, fakeValue, buildPatterns, findHits, setPatterns, getFakeCacheSize } = new Function(harness)();

// ------------------------------------------------------------ tiny runner ----
let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond) {
    if (cond) { passed++; }
    else { failed++; failures.push(name); console.error(`FAIL: ${name}`); }
}
function section(title) { console.log(`\n== ${title} ==`); }

const ALL_ON = {
    name: "T", enabled: true, mode: "blur",
    patterns: { apiKey: true, email: true, phone: true, ip: true, card: true },
    customWords: [],
};

/** Find every match of every built pattern in text using real findHits(); returns [{kind, value, start, end, ms, me}]. */
function findAll(text, profile = ALL_ON) {
    setPatterns(buildPatterns(profile));
    return findHits(text).map((h) => ({
        kind: h.kind,
        value: text.slice(h.s, h.e),
        start: h.s,
        end: h.e,
        ms: h.ms,
        me: h.me,
    }));
}
const matches = (text, profile) => findAll(text, profile).length > 0;
const matchesKind = (text, kind, profile) => findAll(text, profile).some((h) => h.kind === kind);

// ---------------------------------------------------------------- apiKey -----
const dash5 = "-".repeat(5);
const PK = ["PRIVATE", "KEY"].join(" ");
const pemLine = (edge, label) => `${dash5}${edge} ${label}${dash5}`;
const pemBlock = (label, body) => `${pemLine("BEGIN", label)}\n${body}\n${pemLine("END", label)}`;
const dbUrl = (scheme, auth, rest) => `${scheme}://${auth}@${rest}`;

section("apiKey: real formats must match");
const apiPositives = [
    ["sk", "abcdefghijklmnopqrstuvwxyz"].join("-"),
    ["sk", "live", "4eC39HqLyjWDarjtT1zdp7dc"].join("_"),
    ["sk", "test", "4eC39HqLyjWDarjtT1zdp7dc"].join("_"),
    ["pk", "live", "4eC39HqLyjWDarjtT1zdp7dc"].join("_"),
    ["pk", "test", "4eC39HqLyjWDarjtT1zdp7dc"].join("_"),
    ["rk", "live", "4eC39HqLyjWDarjtT1zdp7dc"].join("_"),
    ["rk", "test", "4eC39HqLyjWDarjtT1zdp7dc"].join("_"),
    ["whsec", "4eC39HqLyjWDarjtT1zdp7dc"].join("_"),
    ["AI", "za", "SyD4iE2xVSp8QpW5lLm0yZ8kK9xJ7hG3tR1"].join(""),
    ["ghp", "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij"].join("_"),
    ["gho", "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij"].join("_"),
    ["ghu", "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij"].join("_"),
    ["ghs", "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij"].join("_"),
    ["ghr", "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij"].join("_"),
    ["github", "pat", "11ABCDEFG0abcdefghij1234"].join("_"),
    ["glpat", "AbCdEfGhIjKlMnOpQrSt"].join("-"),
    ["AK", "IA", "IOSFODNN7EXAMPLE"].join(""),
    ["AS", "IA", "IOSFODNN7EXAMPLE"].join(""),
    ["xoxb", "123456789012", "abcdefghijkl"].join("-"),
    ["xoxp", "123456789012", "abcdefghijkl"].join("-"),
    ["xapp", "1", "A0B1C2D3E4", "abcdef"].join("-"),
    ["npm", "abcdefghijklmnopqrstuvwxyz0123456789"].join("_"),
    ["pypi", "AgEIcHlwaS5vcmcCJDEyMzQ1"].join("-"),
    ["hf", "abcdefghijklmnopqrstuvwxyz0123"].join("_"),
    ["SG", "abcdefgh_ijklmnop", "qrstuvwx_yz123456"].join("."),
    ["shpat", "abcdefghijklmnopqrst"].join("_"),
    ["shpca", "abcdefghijklmnopqrst"].join("_"),
    ["shppa", "abcdefghijklmnopqrst"].join("_"),
    ["ya29", "a0AfB_byD3mZxYkLmNoPqRsTuV"].join("."),
    ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0In0", "dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk"].join("."),
    ["AI", "za", "SyD4iE2xVSp8QpW5lLm0yZ8kK9xJ7hG3tR-"].join(""),
    ["sk", "AbCdEf1234567890", ""].join("-"),
    ["sk", "proj", "AbCdEf1234567890", ""].join("-"),
    ["sk", "ant", "api03", "AbCdEf1234567890", ""].join("-"),
    ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0In0", "dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjX-"].join("."),
    ["whsec", "MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw=="].join("_"),
    ["glpat", "AbCdEfGhIjKlMnOpQrSt.01.123456789"].join("-"),
    ["ya29", "a0AfB_byD3", "mZxYkLmNoPqRsTuV"].join("."),
    ["eyJhbGciOiJkaXIiLCJlbmMiOiJBMTI4R0NNIn0", "", "Z_12345678", "abcdefghij", "klmnopqrst"].join("."),
    ["eyJhbGciOiJSU0EtT0FFUCIsImVuYyI6IkEyNTZHQ00ifQ", "OKOawDo13gLc2ojaHV7A", "48V1_ALb6US04U3b", "5eym8TW_c8SuK0ltJ3rpY", "xfBoMYUZodetZdvTi"].join("."),
];
for (const v of apiPositives) {
    const hs = findAll(v);
    check(`apiKey positive exact match: ${v.slice(0, 28)}...`, hs.some((h) => h.kind === "apiKey" && h.value === v));
}

section("apiKey: PEM private key blocks");
const pem = pemBlock(`RSA ${PK}`, "MIIEpAIBAAKCAQEA7\n+fakebase64body==");
check("full PEM block (RSA)", matchesKind(pem, "apiKey"));
check("full PEM block (EC)", matchesKind(pemBlock(`EC ${PK}`, "MHc="), "apiKey"));
check("full PEM block (OPENSSH)", matchesKind(pemBlock(`OPENSSH ${PK}`, "b3BlbnNzaA=="), "apiKey"));
check("full PEM block (DSA)", matchesKind(pemBlock(`DSA ${PK}`, "MIIBuw=="), "apiKey"));
check("full PEM block (ENCRYPTED)", matchesKind(pemBlock(`ENCRYPTED ${PK}`, "MIIFDj=="), "apiKey"));
check("full PEM block (PGP PRIVATE KEY BLOCK)", (() => {
    const pgp = pemBlock(`PGP ${PK} BLOCK`, "lQOYBG...");
    const hs = findAll(pgp);
    return hs.length === 1 && hs[0].kind === "apiKey" && hs[0].value === pgp;
})());
check("PEM >16 KB block matched in full", (() => {
    const bigPem = pemBlock(PK, "A".repeat(24576));
    const hs = findAll(bigPem);
    return hs.length === 1 && hs[0].kind === "apiKey" && hs[0].value === bigPem;
})());
check("PEM mismatched footer masks bare header only", (() => {
    const mis = `${pemLine("BEGIN", `RSA ${PK}`)}\nMIIEpAIBAAKCAQEA7\n${pemLine("END", `EC ${PK}`)}`;
    const hs = findAll(mis);
    return hs.length === 1 && hs[0].value === pemLine("BEGIN", `RSA ${PK}`);
})());
check("PEM consecutive BEGIN headers never cross into next block", (() => {
    const two = `${pemLine("BEGIN", PK)}\nAAA\n${pemBlock(`RSA ${PK}`, "BBB")}`;
    const hs = findAll(two);
    return hs.length === 2 &&
        hs[0].value === pemLine("BEGIN", PK) &&
        hs[1].value === pemBlock(`RSA ${PK}`, "BBB");
})());
check("bare BEGIN line still masked", matchesKind(pemLine("BEGIN", PK), "apiKey"));

section("apiKey: bearer tokens and connection strings");
check("Bearer token", matchesKind("Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456", "apiKey"));
check("Bearer token case-insensitive and tab whitespace",
    matchesKind("Authorization: bearer\tabcdefghijklmnopqrstuvwxyz123456", "apiKey") &&
    matchesKind("Authorization: BEARER   abcdefghijklmnopqrstuvwxyz123456", "apiKey"));
check("Bearer token with trailing Base64 padding =",
    findAll("Authorization: Bearer YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXoxMjM0NQ==").some(
        (h) => h.kind === "apiKey" && h.value === "Bearer YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXoxMjM0NQ==",
    ));
check("postgres URL", matchesKind(dbUrl("postgres", "user:passw0rd", "db.internal:5432/app"), "apiKey"));
check("postgresql URL", matchesKind(dbUrl("postgresql", "user:passw0rd", "db.internal/app"), "apiKey"));
check("postgresql+asyncpg & mysql+pymysql & uppercase POSTGRES:// URLs",
    matchesKind(dbUrl("postgresql+asyncpg", "user:passw0rd", "db.internal:5432/app"), "apiKey") &&
    matchesKind(dbUrl("mysql+pymysql", "user:passw0rd", "db.internal:3306/app"), "apiKey") &&
    matchesKind(dbUrl("POSTGRES", "user:passw0rd", "db.internal:5432/app"), "apiKey"));
check("mysql URL", matchesKind(dbUrl("mysql", "root:hunter2", "localhost/db"), "apiKey"));
check("mongodb+srv URL", matchesKind(dbUrl("mongodb+srv", "u:p", "cluster0.example.net/db"), "apiKey"));
check("redis / rediss / Redis ACL empty-user URLs",
    matchesKind(dbUrl("redis", "default:secret", "redis:6379"), "apiKey") &&
    matchesKind(dbUrl("rediss", "default:secret", "redis:6380"), "apiKey") &&
    matchesKind(dbUrl("redis", ":aclsecret", "redis:6379"), "apiKey"));
check("amqp / amqps URL",
    matchesKind(dbUrl("amqp", "guest:guest", "rabbit:5672"), "apiKey") &&
    matchesKind(dbUrl("amqps", "guest:guest", "rabbit:5671"), "apiKey"));
check("DB URL excludes trailing enclosing punctuation ),;`", (() => {
    const pgShort = dbUrl("postgres", "u:p", "db.internal/app");
    const rdShort = dbUrl("redis", ":s", "r:6379");
    const myShort = dbUrl("mysql", "u:p", "h/db");
    const cases = [
        [`(${pgShort})`, pgShort],
        [`\`${rdShort}\``, rdShort],
        [`${myShort};`, myShort],
        [`${myShort},`, myShort],
    ];
    return cases.every(([inp, exp]) => findAll(inp).some((h) => h.kind === "apiKey" && h.value === exp));
})());
check("non-credential DB URL with query @email is NOT matched as apiKey (only email)", (() => {
    const hs = findAll("postgres://db.internal:5432/app?owner=admin@example.com");
    return !hs.some((h) => h.kind === "apiKey") && hs.some((h) => h.kind === "email" && h.value === "admin@example.com");
})());
check("empty password redis://:@host:6379 is NOT matched", !matchesKind("redis://:@host:6379", "apiKey"));

section("apiKey: lookalikes must NOT match");
const apiNegatives = [
    "sk-tooshort",
    ["sk", "live", "abc"].join("_"),                     // under 16
    ["AK", "IA", "123"].join(""),                          // under 16 body
    ["ak", "ia", "IOSFODNN7EXAMPLE"].join(""),             // lowercase prefix
    ["AI", "za", "TooShort"].join(""),
    ["npm", "short"].join("_"),
    `the word ${["whsec", ""].join("_")} in prose`,
    "Bearer short",
    "ftp://user:pass@host/file",        // scheme not in list
    "sk-fading-circle-dot",
    "sk-navigation-container",
];
for (const v of apiNegatives) check(`apiKey negative: ${v.slice(0, 30)}`, !matchesKind(v, "apiKey"));

section("apiKey: secret_assignment value-only detection");
{
    const envHit = findAll("API_KEY=super_secret_987654");
    check("secret_assignment: .env API_KEY= masks value only and exposes full ms/me bounds",
        envHit.some((h) => h.kind === "apiKey" && h.value === "super_secret_987654" &&
            h.ms === 0 && h.start === 8 && h.end === 27 && h.me === 27) &&
        !envHit.some((h) => h.value.includes("API_KEY")));
    const dbHit = findAll("DB_PASSWORD=MyP@ssw0rd!2026");
    check("secret_assignment: DB_PASSWORD= masks value only",
        dbHit.some((h) => h.kind === "apiKey" && h.value === "MyP@ssw0rd!2026"));
    const csLive = ["cs", "live", "9876543210"].join("_");
    const jsonHit = findAll(`{"client_secret": "${csLive}"}`);
    check("secret_assignment: JSON double-quoted value masks value only",
        jsonHit.some((h) => h.kind === "apiKey" && h.value === csLive));
    const sqHit = findAll("api_key: 'my_secret_key_12345'");
    check("secret_assignment: single-quoted value masks value only",
        sqHit.some((h) => h.kind === "apiKey" && h.value === "my_secret_key_12345"));
    const tokHit = findAll("access_token=tok_abcdef123456");
    check("secret_assignment: access_token= masks value only",
        tokHit.some((h) => h.kind === "apiKey" && h.value === "tok_abcdef123456"));
    const awsSec = [["wJalrX", "UtnFEMI"].join(""), "K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("/");
    for (const [label, line, exp] of [
        ["AWS_SECRET_ACCESS_KEY", `AWS_SECRET_ACCESS_KEY=${awsSec}`, awsSec],
        ["JWT_SECRET", "JWT_SECRET=super_jwt_signing_secret_99", "super_jwt_signing_secret_99"],
        ["NEXTAUTH_SECRET", "NEXTAUTH_SECRET=nextauth_prod_secret_value_12", "nextauth_prod_secret_value_12"],
        ["STRIPE_WEBHOOK_SECRET", "STRIPE_WEBHOOK_SECRET=webhook_signing_secret_1234", "webhook_signing_secret_1234"],
        ["ACCESS_KEY", "ACCESS_KEY=prod_access_key_value_5678", "prod_access_key_value_5678"],
        ["44-char prefix", `${"a".repeat(44)}_api_key=long_prefix_secret_1234`, "long_prefix_secret_1234"],
        ["camelCase userPassword", 'userPassword: "my_camel_password_123"', "my_camel_password_123"],
        ["camelCase sessionToken", "sessionToken=sess_tok_abcdef123456", "sess_tok_abcdef123456"],
        ["camelCase apiSecret", "apiSecret=my_api_secret_value_12", "my_api_secret_value_12"],
        ["camelCase accessToken", "accessToken=acc_tok_abcdef123456", "acc_tok_abcdef123456"],
        ["camelCase clientSecret", "clientSecret=cli_sec_abcdef123456", "cli_sec_abcdef123456"],
        ["camelCase refreshToken", "refreshToken=ref_tok_abcdef123456", "ref_tok_abcdef123456"],
        ["camelCase privateKey", "privateKey=priv_key_abcdef123456", "priv_key_abcdef123456"],
        [">128 char value", `JWT_SECRET=${"xA9_".repeat(75)}`, "xA9_".repeat(75)],
        ["escaped double quotes", 'password="abc\\"def\\"123"', 'abc\\"def\\"123'],
        ["escaped single quotes", "password='abc\\'def\\'123'", "abc\\'def\\'123"],
        ["backtick-quoted assignment", "token=`my_backtick_secret_123`", "my_backtick_secret_123"],
    ]) {
        const hs = findAll(line);
        check(`secret_assignment: ${label}`, hs.some((h) => h.kind === "apiKey" && h.value === exp));
    }
    const qHit = findAll("https://app.example/cb?token=abcdef123456&next=/home");
    check("secret_assignment: URL query param stops before &",
        qHit.length === 1 && qHit[0].kind === "apiKey" && qHit[0].value === "abcdef123456");
}
const secretAssignNegatives = [
    "api_key=abc123",
    "password=changeme",
    "api_key=your_api_key",
    "token=placeholder",
    "token=example",
    "password=password",
    "api_key=undefined",
    "token=null",
    "token=true",
    "token=false",
    "password=********",
    "api_key=xxxxxxxx",
    "token=<your-token>",
    "API_KEY=${MY_API_KEY}",
    "API_KEY=$MY_API_KEY",
    "token=`prefix_${env.SECRET}`",
    "token=process.env.API_KEY",
    'token=os.environ.get("KEY")',
    'token=os.environ["KEY"]',
    "token=import.meta.env.VITE_KEY",
    'token=formData.get("token")',
    "token=formData.get(key)",
    "token=getToken()",
    "password: enter your password here",
    "password: remember your password here",
    '{"password": "Enter your password"}',
    '{"password": "Must be at least 8 characters"}',
    '{"token": "Invalid or expired session token"}',
    '{"apiKey": "Paste your API key from settings"}',
    '{"label": "Forgot password", "password": "Forgot password"}',
    '{"password": "Access denied"}',
    '{"password": "Required"}',
    '{"password": "Invalid."}',
    '{"password": "nullable|string"}',
    '{"password": "required|string|min:8"}',
    '{"password": "أدخل كلمة المرور الخاصة بك"}',
];
for (const v of secretAssignNegatives) {
    check(`secret_assignment negative: ${v}`, !matchesKind(v, "apiKey"));
}

// ------------------------------------------------------------------ email ----
section("email");
check("simple email", matchesKind("reach me at user@example.com please", "email"));
check("tagged email", matchesKind("first.last+tag@sub.domain.co.uk", "email"));
check("no match: single-char TLD", !matchesKind("a@b.c", "email"));
check("no match: missing local", !matchesKind("@nope.com", "email"));
check("no match: missing at", !matchesKind("user example.com", "email"));
check("no match: Retina / image asset filenames",
    !matchesKind("icon@2x.png", "email") &&
    !matchesKind("hero@3x.jpg", "email") &&
    !matchesKind("logo@2x.webp", "email") &&
    !matchesKind("sprite@2x.svg", "email") &&
    !matchesKind("banner@2x.avif", "email") &&
    !matchesKind("favicon@2x.ico", "email"));
check("real domains starting with 2x/3x/10x ARE matched as emails",
    matchesKind("admin@2x.com", "email") &&
    matchesKind("dev@3x.io", "email") &&
    matchesKind("ceo@10x.dev", "email"));
check("email rejects invalid dots and hyphens",
    !matchesKind("..@a.com", "email") &&
    !matchesKind("a@b..com", "email") &&
    !matchesKind("a..b@example.com", "email") &&
    !matchesKind("user@sub.example..com", "email") &&
    !matchesKind("user@-example.com", "email") &&
    !matchesKind("user@example-.com", "email"));
check("email strips leading ellipsis cleanly",
    findAll("...user@example.com").some((h) => h.kind === "email" && h.value === "user@example.com"));
check("email rejects non-email asset and unit extensions",
    ["heic", "pdf", "js", "mjs", "ts", "css", "json", "woff2", "mp4", "wasm", "service", "socket", "timer"]
        .every((ext) => !matchesKind(`icon@2x.${ext}`, "email")));

// ------------------------------------------------------------------ phone ----
section("phone");
check("intl format", matchesKind("call +44 7700 900123 now", "phone"));
check("dashed", matchesKind("010-1234-5678", "phone"));
check("parens", matchesKind("(212) 555 0134", "phone"));
check("bare 10 digits", matchesKind("call 0101234567x".replace("x", ""), "phone"));
check("no match: short number", !matchesKind("dial 911 today", "phone"));
check("no match: space-separated 16 digits (card-like)", !matchesKind("4111 1111 1111 1111", "phone"));
check("dot-separated", matchesKind("reach me at 212.555.0134", "phone"));
check("bare E.164 (+ prefix, 12 digits)", matchesKind("whatsapp +447700900123", "phone"));
check("bare E.164 15 digits", matchesKind("call +123456789012345", "phone"));
check("intl 13 digits with +", matchesKind("+63 2812 345 6789", "phone"));
check("no match: bare 13 digits (card territory)", !matchesKind("ref 1234567890123", "phone"));
check("no match: 16 bare digits", !matchesKind("4111111111111111", "phone"));
check("no match: dot-separated too short", !matchesKind("v1.2.3", "phone"));
check("no match: US ZIP+4 postal code 92998-3874", !matchesKind("ZIP 92998-3874 CA", "phone"));
check("no match: bare ZIP+4 10001-1234", !matchesKind("10001-1234", "phone"));
check("no match: dashed invalid-Luhn card 4111-1111-1111-1112", !matchesKind("4111-1111-1111-1112", "phone"));
check("no match: underscored identifier order_1234567890 and 1234567890_id",
    !matchesKind("order_1234567890 1234567890_id", "phone"));
check("no match: UUID 550e8400-e29b-41d4-a716-446655440000 and all-digit UUID",
    !matchesKind("550e8400-e29b-41d4-a716-446655440000 12345678-1234-4123-8123-446655440000", "phone"));
check("no match: overlong +-prefixed 17-digit number", !matchesKind("+12345678901234567", "phone"));
check("phone greedy skip & balanced parens",
    findAll("Suite 200 212-555-0134").some((h) => h.kind === "phone" && h.value === "212-555-0134") &&
    findAll("Apt 100 (212) 555-0134").some((h) => h.kind === "phone" && h.value === "(212) 555-0134") &&
    findAll("Call (212-555-0134) today").some((h) => h.kind === "phone" && h.value === "212-555-0134") &&
    findAll("Call (01012345678) today").some((h) => h.kind === "phone" && h.value === "01012345678"));
for (const ph of [
    "+44 (0) 7700 900123",
    "+44 (0)7700 900123",
    "010 1234 5678",
    "07700 900123",
    "212 555 0134",
    "010\u20131234\u20135678",
    "+44\u00A07700\u00A0900123",
    "+33 6 12 34 56 78",
    "+34 612 34 56 78",
    "+7 912 345-67-89",
    "+20 2 2735 1234",
    "+81 3-1234-5678",
    "+61 4 1234 5678",
    "+55 11 91234-5678",
    "0044 7700 900123",
    "+\u200E44 7700 900123",
    "01234567890",
]) {
    check(`phone intl/local positive: ${ph}`, findAll(ph).some((h) => h.kind === "phone" && h.value === ph));
}
for (const fp of [
    "37.7749295",
    "-122.4194155",
    "3.141592653",
    "0.123456789",
    "-123456789",
    "-0.123456789",
    "2020-2021-2022",
    "1700000000",
    "1609459200",
    "1073741824",
    "2147483647",
    "1000000000",
]) {
    check(`phone false positive rejected: ${fp}`, !matchesKind(fp, "phone"));
}
check("IPv4 192.168.100.200 matches as ip, not phone",
    findAll("192.168.100.200").every((h) => h.kind === "ip"));

// --------------------------------------------------------------------- ip ----
section("ip / ipv4Valid / ipv6Valid");
check("plain ip", matchesKind("server 192.168.1.20 down", "ip"));
check("edge 0/255", matchesKind("0.0.0.0 255.255.255.255", "ip"));
check("no match: 256", !matchesKind("256.1.1.1", "ip"));
check("no match: leading zeros", !matchesKind("01.02.03.004", "ip"));
check("no match: 3 octets", !matchesKind("10.0.0", "ip"));
check("ipv4Valid enforces 4 octets", !ipv4Valid("1.2.3") && !ipv4Valid("1.2.3.4.5"));
check("ipv4 rejects OIDs, 5-octet, leading dot, and repeated dots",
    !matchesKind("1.3.6.1.2.1.1.1.0", "ip") &&
    !matchesKind("1.2.3.4.5", "ip") &&
    !matchesKind(".1.2.3.4", "ip") &&
    !matchesKind("192.".repeat(5000), "ip"));
check("ipv4Valid rejects empty part", !ipv4Valid("1..2.3"));
check("ipv6: full 8-group", matchesKind("addr 2001:0db8:85a3:0000:0000:8a2e:0370:7334 ok", "ip"));
check("ipv6: compressed :: documentation", matchesKind("2001:db8:400f:80d::200e", "ip"));
check("ipv6: compressed :: in JSON/JSONP", matchesKind('cb({"ip":"2001:db8:2240::31:123"});', "ip"));
check("ipv6: loopback ::1 and ::2",
    findAll("listen [::1]:8080").some((h) => h.kind === "ip" && h.value === "::1") &&
    findAll("addr ::2").some((h) => h.kind === "ip" && h.value === "::2"));
check("ipv6: syslog trailing colon & leading label colon",
    findAll("2001:db8::1: connection refused").some((h) => h.kind === "ip" && h.value === "2001:db8::1") &&
    findAll("client:2001:db8::1").some((h) => h.kind === "ip" && h.value === "2001:db8::1"));
check("ipv6: trailing-:: prefixes (2001:db8::/32, 2606:4700::, fe80::)",
    findAll("2001:db8::/32").some((h) => h.kind === "ip" && h.value === "2001:db8::") &&
    findAll("2606:4700::").some((h) => h.kind === "ip" && h.value === "2606:4700::") &&
    findAll("fe80::").some((h) => h.kind === "ip" && h.value === "fe80::"));
check("ipv6: IPv4-mapped ::ffff:192.0.2.128 and with :port",
    findAll("client ::ffff:192.0.2.128").some((h) => h.kind === "ip" && h.value === "::ffff:192.0.2.128") &&
    findAll("::ffff:192.0.2.128:8080").some((h) => h.kind === "ip" && h.value === "::ffff:192.0.2.128"));
check("ipv6: no match timestamp 12:34:56", !matchesKind("time 12:34:56 UTC", "ip"));
check("ipv6: no match ISO timestamp", !matchesKind("2026-11-24T12:34:56Z", "ip"));
check("ipv6: no match MAC address", !matchesKind("mac 00:1A:2B:3C:4D:5E", "ip"));
check("ipv6: no match CSS/C++ ::before / ::beef / ab::cd / e2e::add / b2b::feed / d3::c1 / aa:bb::cc",
    !matchesKind("div::before { } ::beef ab::cd e2e::add b2b::feed d3::c1 aa:bb::cc", "ip"));
check("ipv6: no match malformed IPv4 tail or :::",
    !matchesKind("2001:db8::192.0.2.1.5", "ip") &&
    !matchesKind("foo:::1", "ip"));
check("ipv6: no match host:port (localhost:8080 / 1234:5678)", !matchesKind("localhost:8080 1234:5678", "ip"));
check("ipv6Valid rejects ip:port", !ipv6Valid("127.0.0.1:8080"));
check("ipv6: patterns.ip=false disables IPv6", !matchesKind("2001:db8:400f:80d::200e", "ip", { ...ALL_ON, patterns: { ...ALL_ON.patterns, ip: false } }));
check("ipv6Valid rejects :::", !ipv6Valid("2001:::1"));

// ------------------------------------------------------------------- card ----
section("card / luhnValid");
check("spaced visa test number", matchesKind("card 4111 1111 1111 1111 here", "card"));
check("dashed visa test number", matchesKind("4111-1111-1111-1111", "card"));
check("contiguous test number", matchesKind("4111111111111111", "card"));
check("no match: bad luhn", !matchesKind("4111 1111 1111 1112", "card"));
check("no match: all-zero 16 digits", !matchesKind("0000 0000 0000 0000", "card") && !luhnValid("0000000000000000") && !luhnValid("0000000000000"));
check("no match: repeated-digit 8888/1111/9999 cards",
    !matchesKind("8888 8888 8888 8888", "card") &&
    !matchesKind("1111 1111 1111 1111", "card") &&
    !luhnValid("8888888888888888") &&
    !luhnValid("9999999999999999"));
check("card match does not swallow trailing space",
    findAll("card 4111 1111 1111 1111 here").some((h) => h.kind === "card" && h.value === "4111 1111 1111 1111"));
check("card adjacent to expiry, CVV, and leading numbers/IPs",
    findAll("4111 1111 1111 1111 12/28").some((h) => h.kind === "card" && h.value === "4111 1111 1111 1111") &&
    findAll("4111 1111 1111 1111 999").some((h) => h.kind === "card" && h.value === "4111 1111 1111 1111") &&
    findAll("5555 5555 5555 4444 09/27").some((h) => h.kind === "card" && h.value === "5555 5555 5555 4444") &&
    findAll("3782 822463 10005 09/27").some((h) => h.kind === "card" && h.value === "3782 822463 10005") &&
    findAll("3782 822463 10005 1234").some((h) => h.kind === "card" && h.value === "3782 822463 10005") &&
    findAll("3056 930902 5904").some((h) => h.kind === "card" && h.value === "3056 930902 5904") &&
    findAll("4111-1111-1111-1111-128").some((h) => h.kind === "card" && h.value === "4111-1111-1111-1111-128") &&
    findAll("4111\u00A01111\u00A01111\u00A01111").some((h) => h.kind === "card" && h.value === "4111\u00A01111\u00A01111\u00A01111") &&
    findAll("4111\u20131111\u20131111\u20131111").some((h) => h.kind === "card" && h.value === "4111\u20131111\u20131111\u20131111") &&
    findAll("Card 1 4111 1111 1111 1111").some((h) => h.kind === "card" && h.value === "4111 1111 1111 1111") &&
    findAll("CVV 123 4111 1111 1111 1111").some((h) => h.kind === "card" && h.value === "4111 1111 1111 1111") &&
    findAll("192.168.1.20 4111 1111 1111 1111").some((h) => h.kind === "card" && h.value === "4111 1111 1111 1111"));
check("card rejects 20+ tracking, floats, years, calendar runs, Unix ms timestamps, mixed seps, +phone",
    !matchesKind("4111 1111 1111 1111 1234", "card") &&
    !matchesKind("0.4111111111111111", "card") &&
    !matchesKind("2002 2003 2004 2005", "card") &&
    !matchesKind("8 9 10 11 12 13 14 15 16 17", "card") &&
    !matchesKind("1700000000004", "card") &&
    !matchesKind("1600000000006", "card") &&
    !matchesKind("4111 1111-1111 1111", "card") &&
    !matchesKind("+44123456789013", "card") &&
    matchesKind("+44123456789013", "phone"));
check("no match: hyphenated ID containing 16 digits",
    !matchesKind("id-4111-1111-1111-1111 4111-1111-1111-1111-9999", "card"));
check("no match: 12 digits", !matchesKind("4111 1111 1111", "card"));
check("luhnValid bounds",
    !luhnValid("411111") &&
    !luhnValid("411111111111") &&
    !luhnValid("4111111111111") &&
    luhnValid("4111111111119") &&
    !luhnValid("41111111111111111110") &&
    luhnValid("4111 1111 1111 1111") === true);
check("luhnValid: amex 15-digit test", luhnValid("378282246310005"));
check("luhnValid: diners 14-digit test", luhnValid("30569309025904"));

section("findHits: overlap merging & priority");
{
    const o1 = findAll("10.0.0.0 4111 1111 1111 1111");
    check("overlap merge: ip + card preserves both without leak",
        o1.some((h) => h.kind === "ip" && h.value === "10.0.0.0") &&
        o1.some((h) => h.kind === "card" && h.value === "4111 1111 1111 1111"));
    const o2 = findAll("+1 4111 1111 1111 1111");
    check("overlap merge: +1 phone + card merges full span with card priority",
        o2.length === 1 && o2[0].kind === "card" && o2[0].value === "+1 4111 1111 1111 1111");
    const o3 = findAll("Bearer 12345678901234567890@example.com");
    check("overlap merge: Bearer + email merges full span with apiKey priority",
        o3.length === 1 && o3[0].kind === "apiKey" && o3[0].value === "Bearer 12345678901234567890@example.com");
    const o4 = findAll("contact alice@example.com", { ...ALL_ON, customWords: ["contact alice"] });
    check("overlap merge: customWord + email merges full span with email priority",
        o4.length === 1 && o4[0].kind === "email" && o4[0].value === "contact alice@example.com");
    const acmeTok = ["Acme", "sk", "proj1234567890abcdef"].join("-");
    const o5 = findAll(acmeTok, { ...ALL_ON, customWords: ["Acme-sk"] });
    check("overlap merge: customWord + apiKey merges full span with apiKey priority",
        o5.length === 1 && o5[0].kind === "apiKey" && o5[0].value === acmeTok);
    const o6 = findAll(["sk", "live", "secret1234567890"].join("-") /* check ms/me equality on plain token */);
    check("plain token ms/me equal start/end", o6.length === 1 && o6[0].ms === o6[0].start && o6[0].me === o6[0].end);
}

section("Arabic-Indic & Persian digit normalization");
check("normalizeDigits preserves length 1:1",
    normalizeDigits("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹") === "01234567890123456789");
check("Arabic-Indic intl phone detected", matchesKind("call +٤٤ ٧٧٠٠ ٩٠٠١٢٣ now", "phone"));
check("Persian dashed phone detected", matchesKind("۰۹۱۲-۳۴۵-۶۷۸۹", "phone"));
check("Arabic-Indic bare 11-digit phone detected", matchesKind("٠١٠١٢٣٤٥٦٧٨", "phone"));
check("Arabic-Indic IPv4 detected", matchesKind("server ١٩٢.١٦٨.١.٢٠ ok", "ip"));
check("Persian IPv4 detected", matchesKind("server ۱۹۲.۱۶۸.۱.۲۰ ok", "ip"));
check("Arabic-Indic Luhn-valid card detected verbatim",
    findAll("card ٤١١١ ١١١١ ١١١١ ١١١١ end").some((h) => h.kind === "card" && h.value === "٤١١١ ١١١١ ١١١١ ١١١١"));
check("Persian dashed Luhn-valid card detected verbatim",
    findAll("۴۱۱۱-۱۱۱۱-۱۱۱۱-۱۱۱۱").some((h) => h.kind === "card" && h.value === "۴۱۱۱-۱۱۱۱-۱۱۱۱-۱۱۱۱"));
check("Arabic-Indic repeated-digit card rejected", !matchesKind("٨٨٨٨ ٨٨٨٨ ٨٨٨٨ ٨٨٨٨", "card"));

// ------------------------------------------------------------ custom words ---
section("custom words");
const customProfile = {
    ...ALL_ON,
    patterns: { apiKey: false, email: false, phone: false, ip: false, card: false },
    customWords: ["AcmeCorp", "Project X", "C++", "a.b"],
};
check("custom word matches", matchesKind("welcome to AcmeCorp portal", "custom", customProfile));
check("custom word case-insensitive", matchesKind("ACMECORP", "custom", customProfile));
check("custom word with space", matchesKind("discuss Project X tomorrow", "custom", customProfile));
check("regex chars escaped (C++)", matchesKind("I like C++ a lot", "custom", customProfile));
check("escaped dot: a.b does not match axb", !matchesKind("axb", "custom", customProfile));
check("1-char words ignored", buildPatterns({ ...customProfile, customWords: ["x"] }).length === 0);
check("custom words deduped & sorted longest-first (Acme Corp before Acme)", (() => {
    const hits = findAll("Welcome to Acme Corp portal", {
        ...customProfile,
        customWords: ["Acme", "acme", "Acme Corp"],
    });
    return hits.length === 1 && hits[0].kind === "custom" && hits[0].value === "Acme Corp";
})());
check("buildPatterns tolerates partial profile without patterns/customWords", (() => {
    const pats = buildPatterns({ name: "Broken" });
    return Array.isArray(pats) && pats.length > 0;
})());
check("customWords: digit normalization runs before deduplication", (() => {
    const pats = buildPatterns({ ...customProfile, customWords: ["Project ١٢", "Project 12"] });
    return pats.length === 1 && !pats[0].regex.source.includes("|");
})());
check("customWords: single surrogate-pair emoji and punctuation-only rejected",
    buildPatterns({ ...customProfile, customWords: ["🔥", "---", "...", "!!!", "🔥🔥"] }).length === 0);
check("customWords: Arabic, Cyrillic, CJK case-insensitive Unicode matching",
    matchesKind("هذا مشروع سري للغاية", "custom", { ...customProfile, customWords: ["مشروع سري"] }) &&
    matchesKind("наш секрет здесь", "custom", { ...customProfile, customWords: ["Секрет"] }) &&
    matchesKind("これは秘密です", "custom", { ...customProfile, customWords: ["秘密"] }));
check("customWords: caps compiled entries at 1000", (() => {
    const many = Array.from({ length: 1200 }, (_, i) => `wordItem${i}`);
    const pats = buildPatterns({ ...customProfile, customWords: many });
    return pats.length === 1 && pats[0].regex.source.split("|").length === 1000;
})());
check("customWords: rejects >128-char and 13,000-char words while accepting 128-char word and keeping built-in detectors", (() => {
    const w128 = "a".repeat(128);
    const w129 = "b".repeat(129);
    const w13k = "c".repeat(13000);
    const pats = buildPatterns({ ...customProfile, customWords: [w128, w129, w13k, "!!!"] });
    const hits = findAll(`user@example.com ${w128} ${w13k}`, { ...ALL_ON, customWords: [w128, w129, w13k, "!!!"] });
    return pats.length === 1 &&
        pats[0].regex.source.includes(w128) &&
        !pats[0].regex.source.includes("|") &&
        hits.some((h) => h.kind === "email" && h.value === "user@example.com") &&
        hits.some((h) => h.kind === "custom" && h.value === w128) &&
        !hits.some((h) => h.value === w13k);
})());
check("findHits: try/catch isolates throwing regex or match callback without killing remaining patterns", (() => {
    const healthy = buildPatterns(ALL_ON);
    const throwingRegexPat = {
        kind: "custom",
        regex: {
            lastIndex: 0,
            exec() { throw new RangeError("Maximum call stack size exceeded"); },
        },
    };
    const throwingMatchPat = {
        kind: "custom",
        match() { throw new Error("boom"); },
    };
    setPatterns([throwingRegexPat, throwingMatchPat, ...healthy]);
    let threw = false;
    let hits = [];
    try {
        hits = findHits("mail user@example.com and ip 10.0.0.1");
    }
    catch {
        threw = true;
    }
    return !threw &&
        hits.some((h) => h.kind === "email") &&
        hits.some((h) => h.kind === "ip");
})());

// -------------------------------------------------------------- fakeValue ----
section("fakeValue");
clearFakeCache();
check("email fake is an example.com address", /^user\d+@example\.com$/.test(fakeValue("email", "real.person@corp.example")));
check("card fake is the neutral placeholder", fakeValue("card", "4111 1111 1111 1111") === "0000 0000 0000 0000");
check("ip fake stays in TEST-NET-1", /^192\.0\.2\.\d+$/.test(fakeValue("ip", "10.1.2.3")));
check("ipv6 fake stays in RFC 3849 2001:db8::", /^2001:db8::\d+$/.test(fakeValue("ip", "2001:db8:400f:80d::200e")));
check("apiKey fake preserves only the exact vendor prefix for valid structured tokens", (() => {
    const whsecTok = ["whsec", "MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw=="].join("_");
    const f1 = fakeValue("apiKey", ["sk", "live", "4eC39HqLyjWDarjt"].join("_"));
    const f2 = fakeValue("apiKey", ["sk", "proj1234567890abcdef"].join("-"));
    const f3 = fakeValue("apiKey", ["hf", "abcdefghijklmnopqrstuvwxyz0123"].join("_"));
    const f4 = fakeValue("apiKey", ["hf", "My$ecret!"].join("_"));
    const f5 = fakeValue("apiKey", whsecTok);
    return f1.startsWith(["sk", "live", ""].join("_")) && !f1.includes("4eC3") &&
        f2.startsWith("sk-x") && !f2.includes("proj") &&
        f3.startsWith(["hf", "x"].join("_")) && !f3.includes("abcd") &&
        f4 === "••••••••••••" &&
        f5.startsWith(["whsec", "x"].join("_")) && f5.length === whsecTok.length;
})());
check("apiKey fake redacts short prefix-like passwords completely",
    fakeValue("apiKey", ["sk", "mysecretpass"].join("-")) === "••••••••••••" &&
    fakeValue("apiKey", ["ghp", "shortsecret"].join("_")) === "••••••••••••");
check("apiKey fake redacts non-prefixed secrets/passwords completely (no symbol or prefix leak)", (() => {
    const cases = ["Pass!@#$", "!@#$%^&*()", "Hunter2!", dbUrl("postgres", "u:p", "db.internal/app")];
    return cases.every((c) => {
        const f = fakeValue("apiKey", c);
        return f === "••••••••••••" && !/[!@#$%^&*()]/.test(f) && !f.includes("Pass") && !f.includes("Hunt");
    });
})());
check("same original maps to same fake", fakeValue("email", "dup@x.example") === fakeValue("email", "dup@x.example"));
check("fakeValue keys by kind so same text across kinds never collides",
    fakeValue("ip", "10.1.2.3") !== fakeValue("custom", "10.1.2.3"));
check("fakeValue isolates per-kind counters and skips caching deterministic kinds", (() => {
    clearFakeCache();
    fakeValue("card", "4111 1111 1111 1111");
    fakeValue("custom", "AcmeCorp");
    fakeValue("apiKey", ["sk", "live", "4eC39HqLyjWDarjt"].join("_"));
    const cacheAfterDet = getFakeCacheSize();
    const e1 = fakeValue("email", "a@x.test");
    const p1 = fakeValue("phone", "+44 7700 900123");
    const i1 = fakeValue("ip", "10.0.0.1");
    return cacheAfterDet === 0 && e1 === "user1@example.com" && p1 === "+1 555 010 1001" && i1 === "192.0.2.2";
})());
check("fakeValue LRU eviction at 2000 stateful entries and clearFakeCache reset", (() => {
    clearFakeCache();
    let firstVal = "";
    let secondVal = "";
    for (let i = 0; i < 2000; i++) {
        const v = fakeValue("email", `evict-${i}@example.org`);
        if (i === 0) firstVal = v;
        if (i === 1) secondVal = v;
    }
    const sizeAtCap = getFakeCacheSize();
    const refreshedFirst = fakeValue("email", "evict-0@example.org");
    fakeValue("email", "evict-2000@example.org");
    const sizeAfterInsert = getFakeCacheSize();
    const stillFirst = fakeValue("email", "evict-0@example.org");
    const evictedSecond = fakeValue("email", "evict-1@example.org");
    clearFakeCache();
    const sizeAfterClear = getFakeCacheSize();
    const resetEmail = fakeValue("email", "fresh@example.org");
    return sizeAtCap === 2000 &&
        sizeAfterInsert === 2000 &&
        refreshedFirst === firstVal &&
        stillFirst === firstVal &&
        evictedSecond !== secondVal &&
        sizeAfterClear === 0 &&
        resetEmail === "user1@example.com";
})());
check("custom fake is blocks", /^█+$/.test(fakeValue("custom", "SecretProject")));

// -------------------------------------------------------------- summary ------
section("fuzz: detectors never throw, results always sane");
{
    // deterministic PRNG so failures reproduce
    let seed = 0xC0FFEE;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const pats = buildPatterns(ALL_ON);
    setPatterns(pats);
    const alphabets = [
        "0123456789+-(). ",
        ["sk", "live", "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"].join("_"),
        "@.!#$%^&*()[]{}\\'\"<>?/",
        "\u0000\u0001\u00e9\u4e2d\ud83d\ude00\t\n\r",
    ];
    let threw = null;
    let totalMatches = 0;
    let saneHits = true;
    try {
        for (let i = 0; i < 500; i++) {
            const alpha = alphabets[i % alphabets.length];
            const len = 1 + Math.floor(rnd() * 400);
            let s = "";
            for (let j = 0; j < len; j++) s += alpha[Math.floor(rnd() * alpha.length)];
            const hs = findHits(s);
            let prevEnd = 0;
            for (const h of hs) {
                totalMatches++;
                if (!(h.s >= 0 && h.s < h.e && h.e <= s.length && h.ms <= h.s && h.me >= h.e && h.s >= prevEnd)) {
                    saneHits = false;
                }
                prevEnd = h.e;
            }
        }
    } catch (e) { threw = e; }
    check("fuzz: 500 adversarial strings via findHits, no throw & sane non-overlapping hits", threw === null && saneHits);
    if (threw) console.error("fuzz threw:", threw.message);
    console.log(`   (fuzz produced ${totalMatches} merged hits)`);
}

section("ReDoS & bulk log fail-closed checks");
{
    setPatterns(buildPatterns(ALL_ON));
    const emailPat = buildPatterns({ ...ALL_ON, patterns: { apiKey: false, email: true, phone: false, ip: false, card: false } })[0];
    const advHyphen = "4-".repeat(5000);
    const advDots = "192.".repeat(2500);
    // Warmup + timing check
    findHits(advHyphen);
    emailPat.regex.lastIndex = 0;
    emailPat.regex.exec(advDots);
    const t0 = performance.now();
    const h1 = findHits(advHyphen);
    emailPat.regex.lastIndex = 0;
    const m1 = emailPat.regex.exec(advHyphen);
    emailPat.regex.lastIndex = 0;
    const m2 = emailPat.regex.exec(advDots);
    const elapsed = performance.now() - t0;
    check(`ReDoS: 10k adversarial hyphen/dot strings complete < 75 ms (${elapsed.toFixed(2)} ms)`,
        elapsed < 75 && h1.length === 0 && m1 === null && m2 === null);

    const advDbUrl20 = "redis://a:".repeat(2000) + " @";
    const advDbUrl40 = "redis://a:".repeat(4000) + " @";
    const advPgUrl20 = "postgres://u:p/".repeat(1333) + " @";
    const advPem20 = pemLine("BEGIN", PK).repeat(740) + `${dash5}END `;
    const advPem100 = pemLine("BEGIN", PK).repeat(3700) + `${dash5}END `;
    findHits(advDbUrl20.slice(0, 1000));
    findHits(advPem20.slice(0, 1000));

    const tDb20 = performance.now();
    const dbHits20 = findHits(advDbUrl20);
    const dtDb20 = performance.now() - tDb20;

    const tDb40 = performance.now();
    const dbHits40 = findHits(advDbUrl40);
    const dtDb40 = performance.now() - tDb40;

    const tPg20 = performance.now();
    const pgHits20 = findHits(advPgUrl20);
    const dtPg20 = performance.now() - tPg20;

    const tPem20 = performance.now();
    const pemHits20 = findHits(advPem20);
    const dtPem20 = performance.now() - tPem20;

    const tPem100 = performance.now();
    const pemHits100 = findHits(advPem100);
    const dtPem100 = performance.now() - tPem100;

    check(`ReDoS: 20k DB URL (with @) completes < 75 ms (${dtDb20.toFixed(2)} ms)`, dtDb20 < 75 && dbHits20.length === 0);
    check(`ReDoS: 40k DB URL (with @) completes < 75 ms (${dtDb40.toFixed(2)} ms)`, dtDb40 < 75 && dbHits40.length === 0);
    check(`ReDoS: 20k PG URL (with @) completes < 75 ms (${dtPg20.toFixed(2)} ms)`, dtPg20 < 75 && pgHits20.length === 0);
    check(`ReDoS: 20k unclosed PEM + END completes < 75 ms (${dtPem20.toFixed(2)} ms)`, dtPem20 < 75 && pemHits20.length === 740);
    check(`ReDoS: 100k unclosed PEM + END completes < 75 ms (${dtPem100.toFixed(2)} ms)`, dtPem100 < 75 && pemHits100.length === 3700);

    const log250 = Array.from({ length: 250 }, (_, i) => `12:34:${String(i % 60).padStart(2, "0")} user${i}@example.com`).join("\n")
        + "\n2001:0db8:85a3:0000:0000:8a2e:0370:7334";
    const bulkHits = findHits(log250);
    check("bulk log: 250 timestamps + 250 emails + trailing IPv6 masks all 251 secrets",
        bulkHits.filter((h) => h.kind === "email").length === 250 &&
        bulkHits.filter((h) => h.kind === "ip").length === 1);
}

section("Batch 2: detector accuracy, bidi/NFC offset mapping, boundaries, and fake JWT");
{
    // 1. Payment cards: 4242, 5454, 13-digit Visa, 19-digit UnionPay, and false-positive guards
    for (const c of [
        "4242 4242 4242 4242",
        "4242-4242-4242-4242",
        "4242424242424242",
        "5454 5454 5454 5454",
        "4111 1111 11119",
        "4111-1111-11119",
        "6221 2600 0000 0000 126",
    ]) {
        check(`Batch 2 card positive: ${c}`, findAll(c).some((h) => h.kind === "card" && h.value === c));
    }
    for (const c of [
        "0000 0000 0000 0000",
        "1111 1111 1111 1111",
        "1004 1005 1006 1007",
        "2024 2025 2026 2027",
        "2001 2015 2067 2089",
        "4111 1111 1111 1111 1234",
    ]) {
        check(`Batch 2 card negative: ${c}`, !matchesKind(c, "card"));
    }

    // 2. IPv4 trailing sentence period
    check("Batch 2 IPv4 trailing sentence period: 'Your IP is 203.0.113.45.'",
        findAll("Your IP is 203.0.113.45.").some((h) => h.kind === "ip" && h.value === "203.0.113.45"));
    check("Batch 2 IPv4 trailing sentence period: 'host 192.168.1.1.'",
        findAll("host 192.168.1.1.").some((h) => h.kind === "ip" && h.value === "192.168.1.1"));
    check("Batch 2 IPv4 still rejects OIDs and 1.2.3.4.foo",
        !matchesKind("1.2.3.4.5", "ip") &&
        !matchesKind("1.3.6.1.2.1.1.1.0", "ip") &&
        !matchesKind("1.2.3.4.foo", "ip"));

    // 3. Secret assignments: .env empty line, Python subscripts, key names, Authorization: Basic, &, passphrases
    check("Batch 2 .env empty assignment does not bleed across newline",
        findAll("S3_BUCKET_NAME=\nAWS_REGION=us-east-1").length === 0);
    for (const [label, line, exp] of [
        ["Python subscript double quotes", 'os.environ["API_SECRET"] = "super_secret_value_123"', "super_secret_value_123"],
        ["Python subscript single quotes", "config['DB_PASSWORD'] = 'my_db_pass_123'", "my_db_pass_123"],
        ["SIGNING_KEY", "SIGNING_KEY=sig_prod_secret_987654", "sig_prod_secret_987654"],
        ["ENCRYPTION_KEY", "ENCRYPTION_KEY=enc_prod_secret_987654", "enc_prod_secret_987654"],
        ["MASTER_KEY", "MASTER_KEY=mst_prod_secret_987654", "mst_prod_secret_987654"],
        ["camelCase signingKey", "signingKey: my_signing_key_1234", "my_signing_key_1234"],
        ["camelCase encryptionKey", "encryptionKey=my_encrypt_key_1234", "my_encrypt_key_1234"],
        ["camelCase masterKey", 'masterKey="my_master_key_1234"', "my_master_key_1234"],
        ["Authorization: Basic", "Authorization: Basic dXNlcjpwYXNzMTIzNDU=", "dXNlcjpwYXNzMTIzNDU="],
        ["Unquoted colon password with &", "password: Tr0ub4dor&3x", "Tr0ub4dor&3x"],
        ["Unquoted = password with &", "DB_PASSWORD=Tr0ub4dor&3x", "Tr0ub4dor&3x"],
        ["Quoted passphrase", 'export DB_PASSWORD="correct horse battery staple"', "correct horse battery staple"],
    ]) {
        const hs = findAll(line);
        check(`Batch 2 secret: ${label}`, hs.some((h) => h.kind === "apiKey" && h.value === exp));
    }
    const qAmp = findAll("https://app.example/cb?token=abcdef123456&next=/home");
    check("Batch 2 URL query param with & still masks only token value",
        qAmp.length === 1 && qAmp[0].kind === "apiKey" && qAmp[0].value === "abcdef123456");

    // 4. Invisible bidi / zero-width chars + NFD normalization with exact UTF-16 offset mapping
    const bidiCases = [
        ["phone", "prefix ", "+20 114 \u200F 382 \u200F 0722", " suffix"],
        ["card", "card ", "4111 \u200F 1111 \u200F 1111 \u200F 1111", " end"],
        ["email", "mail ", "user@exa\u200Fmple.com", " ok"],
        ["phone", "wa ", "+2011\u200B43820722", "!"],
    ];
    for (const [kind, pre, secret, post] of bidiCases) {
        const full = `${pre}${secret}${post}`;
        const hs = findAll(full);
        check(`Batch 2 bidi/ZWSP exact offset mapping (${kind})`,
            hs.some((h) => h.kind === kind && h.start === pre.length && h.end === pre.length + secret.length && h.value === secret));
    }
    const nfdAr = "prefix \u0627\u0654\u062D\u0645\u062F suffix"; // decomposed أحمد
    const nfdHits = findAll(nfdAr, { ...ALL_ON, customWords: ["\u0623\u062D\u0645\u062F"] });
    check("Batch 2 NFD Arabic text matches NFC custom word with exact UTF-16 offsets",
        nfdHits.length === 1 && nfdHits[0].kind === "custom" && nfdHits[0].value === "\u0627\u0654\u062D\u0645\u062F");
    const fastCheck = prepareScanText("plain ascii text 12345");
    check("Batch 2 prepareScanText fast-path returns zero-allocation null maps for ASCII",
        fastCheck.text === "plain ascii text 12345" && fastCheck.startMap === null && fastCheck.endMap === null);

    // 5. Unicode-aware word boundaries for custom words
    const cwProf = {
        ...ALL_ON,
        patterns: { apiKey: false, email: false, phone: false, ip: false, card: false },
        customWords: ["AcmeCorp", "C++", "شركة النور", "cafe\u0301"],
    };
    check("Batch 2 custom word boundary: AcmeCorp matches AcmeCorp/acmecorp, NOT AcmeCorporation",
        matchesKind("welcome AcmeCorp", "custom", cwProf) &&
        matchesKind("welcome acmecorp", "custom", cwProf) &&
        !matchesKind("welcome AcmeCorporation", "custom", cwProf));
    check("Batch 2 custom word boundary: C++, Arabic, and NFC-normalized accented word match",
        matchesKind("use C++ daily", "custom", cwProf) &&
        matchesKind("تقرير شركة النور اليوم", "custom", cwProf) &&
        matchesKind("visit caf\u00E9 now", "custom", cwProf));

    // 6. Phone edge cases & bare 12-digit rejection
    for (const ph of ["+971 501234567", "+55 (18) 867 317484", "+49/30/12345678"]) {
        check(`Batch 2 phone intl: ${ph}`, findAll(ph).some((h) => h.kind === "phone" && h.value === ph));
    }
    check("Batch 2 phone rejects bare 12-digit non-0-leading ID (411111111111)",
        !matchesKind("411111111111", "phone"));

    // 7. Fake JWT preserves dot positions and total length
    const jws = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0In0", "dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk"].join(".");
    const jwe = ["eyJhbGciOiJkaXIiLCJlbmMiOiJBMTI4R0NNIn0", "", "Z_12345678", "abcdefghij", "klmnopqrst"].join(".");
    const fakeJws = fakeValue("apiKey", jws);
    const fakeJwe = fakeValue("apiKey", jwe);
    const dotIdx = (s) => [...s].map((c, i) => (c === "." ? i : -1)).filter((i) => i >= 0).join(",");
    check("Batch 2 fakeValue JWT preserves dot positions and length",
        fakeJws.length === jws.length && dotIdx(fakeJws) === dotIdx(jws) && fakeJws.startsWith("eyJ") &&
        fakeJwe.length === jwe.length && dotIdx(fakeJwe) === dotIdx(jwe) && fakeJwe.startsWith("eyJ") &&
        !fakeJws.includes("Gci") && !fakeJwe.includes("Gci"));

    // 8. ReDoS linearity on Batch 2 patterns (20k-40k)
    setPatterns(buildPatterns(ALL_ON));
    const advBasic = "Authorization: Basic ".repeat(1000) + "!!!!";
    const advEnvAmp = "DB_PASSWORD=a&b&c&d&".repeat(1200) + " ";
    const advBidi = ("1\u200F ").repeat(10000);
    findHits(advBasic.slice(0, 500));
    const tB = performance.now();
    findHits(advBasic);
    const dtB = performance.now() - tB;
    const tE = performance.now();
    findHits(advEnvAmp);
    const dtE = performance.now() - tE;
    const tBi = performance.now();
    findHits(advBidi);
    const dtBi = performance.now() - tBi;
    check(`Batch 2 ReDoS: 20k Basic/env-&/bidi complete < 75 ms (${dtB.toFixed(2)}/${dtE.toFixed(2)}/${dtBi.toFixed(2)} ms)`,
        dtB < 75 && dtE < 75 && dtBi < 75);
}

section("Batch 3: priority tie-breaking and exact ipv4Valid / luhnValid boundaries");
{
    // Exact ipv4Valid 0..255 octet boundaries
    check("ipv4Valid exact boundaries (0.0.0.0 & 255.255.255.255 valid; 256 & leading zero invalid)",
        ipv4Valid("0.0.0.0") === true &&
        ipv4Valid("255.255.255.255") === true &&
        ipv4Valid("256.0.0.1") === false &&
        ipv4Valid("0.256.0.1") === false &&
        ipv4Valid("0.0.0.256") === false &&
        ipv4Valid("01.2.3.4") === false);

    // Exact luhnValid min=13 / max=19 digit boundaries (all Luhn-sum-divisible-by-10)
    check("luhnValid exact length boundaries (12 invalid, 13 & 19 valid, 20 invalid)",
        luhnValid("411111111117") === false &&
        luhnValid("4111111111119") === true &&
        luhnValid("6221260000000000126") === true &&
        luhnValid("41111111111111111115") === false);

    // Full 6-tier overlap priority tie-breaking: apiKey > card > email > phone > ip > custom
    const mkPat = (kind) => ({ kind, regex: /X123456789012345X/g });
    setPatterns([mkPat("custom"), mkPat("ip"), mkPat("phone"), mkPat("email"), mkPat("card"), mkPat("apiKey")]);
    const hApi = findHits("X123456789012345X");
    setPatterns([mkPat("custom"), mkPat("ip"), mkPat("phone"), mkPat("email"), mkPat("card")]);
    const hCard = findHits("X123456789012345X");
    setPatterns([mkPat("custom"), mkPat("ip"), mkPat("phone"), mkPat("email")]);
    const hEmail = findHits("X123456789012345X");
    setPatterns([mkPat("custom"), mkPat("ip"), mkPat("phone")]);
    const hPhone = findHits("X123456789012345X");
    setPatterns([mkPat("custom"), mkPat("ip")]);
    const hIp = findHits("X123456789012345X");
    setPatterns([mkPat("custom")]);
    const hCustom = findHits("X123456789012345X");
    // Also verify real input overlap: ip > custom and phone > custom
    const ipVsCustom = findAll("203.0.113.45", { ...ALL_ON, customWords: ["203.0.113"] });
    const phoneVsCustom = findAll("+1 555 010 9999", { ...ALL_ON, customWords: ["555 010"] });
    check("findHits overlap priority tie-breaking (apiKey > card > email > phone > ip > custom)",
        hApi.length === 1 && hApi[0].kind === "apiKey" &&
        hCard.length === 1 && hCard[0].kind === "card" &&
        hEmail.length === 1 && hEmail[0].kind === "email" &&
        hPhone.length === 1 && hPhone[0].kind === "phone" &&
        hIp.length === 1 && hIp[0].kind === "ip" &&
        hCustom.length === 1 && hCustom[0].kind === "custom" &&
        ipVsCustom.length === 1 && ipVsCustom[0].kind === "ip" &&
        phoneVsCustom.length === 1 && phoneVsCustom[0].kind === "phone");
}

section("v1.0.2: soft hyphen, bidi isolate boundaries, Unicode email local parts, Postgres userinfo, and 13-digit grouped cards");
{
    setPatterns(buildPatterns(ALL_ON));

    // Soft hyphen U+00AD in email
    const softEmail = "john.doe@exam\u00ADple.com";
    const softHits = findAll(`mail ${softEmail} ok`);
    check("v1.0.2 email soft hyphen U+00AD strips and masks full 21-char email",
        softHits.length === 1 && softHits[0].kind === "email" && softHits[0].value === softEmail);

    // Bidi isolate / directional marks isolate adjacent ASCII tokens
    const isoText = "x\u2066john.doe@example.com\u2069y";
    const isoHits = findAll(isoText);
    check("v1.0.2 bidi isolates U+2066..U+2069 never swallow adjacent x/y",
        isoHits.length === 1 && isoHits[0].kind === "email" &&
        isoHits[0].value === "john.doe@example.com" &&
        isoHits[0].start === 2 && isoHits[0].end === 22);

    const embText = "x\u202Ajohn.doe@example.com\u202Cy";
    const embHits = findAll(embText);
    check("v1.0.2 directional marks U+202A..U+202E never swallow adjacent x/y",
        embHits.length === 1 && embHits[0].kind === "email" &&
        embHits[0].value === "john.doe@example.com" &&
        embHits[0].start === 2 && embHits[0].end === 22);

    // NFC and NFD Unicode email local parts
    for (const uEmail of ["j\u00F6hn@example.com", "jo\u0308hn@example.com", "joh\u0308n@example.com"]) {
        const hs = findAll(`mail ${uEmail} ok`);
        check(`v1.0.2 Unicode email local part masked completely: ${JSON.stringify(uEmail)}`,
            hs.length === 1 && hs[0].kind === "email" && hs[0].value === uEmail);
    }
    check("v1.0.2 Arabic/RTL prose produces zero email false positives",
        !matchesKind("مرحبا بكم في صفحة الاختبار العربية من دون بريد إلكتروني", "email") &&
        findAll("البريد: john@example.com شكرا").every((h) => h.kind === "email" && h.value === "john@example.com"));

    // Passwordless Postgres userinfo URL is not misclassified as email
    check("v1.0.2 passwordless postgres://app@db.example.com/mydb produces 0 hits",
        findAll("postgres://app@db.example.com/mydb").length === 0);
    check("v1.0.2 postgres URL with password still matches as apiKey",
        findAll(dbUrl("postgres", "user:pass", "db.example.com/mydb")).some((h) => h.kind === "apiKey"));
    check("v1.0.2 postgres URL with query ?owner=admin@example.com still matches email",
        findAll("postgres://db.internal:5432/app?owner=admin@example.com").some((h) => h.kind === "email" && h.value === "admin@example.com"));

    // 13-digit grouped Visa cards (4-4-4-1)
    check("v1.0.2 13-digit grouped Visa cards (space & dash) match when Luhn-valid",
        findAll("4222 2222 2222 2").some((h) => h.kind === "card" && h.value === "4222 2222 2222 2") &&
        findAll("4222-2222-2222-2").some((h) => h.kind === "card" && h.value === "4222-2222-2222-2") &&
        !matchesKind("4222 2222 2222 3", "card"));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) { console.error("Failures:", failures.join(" | ")); process.exit(1); }
