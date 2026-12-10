/**
 * LeakVeil Web - Reproducible MV3 Store Packaging Script (zero dependencies).
 * Exports clean unpacked bundle to dist/store/ and reproducible ZIP to
 * dist/LeakVeil-Web-v<version>-store.zip containing ONLY runtime files.
 *
 * Run: npm run package
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const ROOT = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const RUNTIME_ALLOWLIST = [
    "manifest.json",
    "background.js",
    "content.css",
    "content.js",
    "popup.html",
    "popup.js",
    "options.html",
    "options.js",
    "icons/icon16.png",
    "icons/icon48.png",
    "icons/icon128.png",
    "LICENSE",
    "NOTICE.txt",
];

// Standard CRC-32 table (IEEE 802.3)
const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        t[i] = c >>> 0;
    }
    return t;
})();

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
    // Fixed DOS date/time: 1980-01-01 00:00:00 -> reproducible archives
    const dosTime = 0x0000;
    const dosDate = 0x0021;
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const { name, data } of entries) {
        if (name.includes("\\")) throw new Error(`Backslash in ZIP entry path: ${name}`);
        const nameBuf = Buffer.from(name, "utf8");
        const crc = crc32(data);
        const compressed = zlib.deflateRawSync(data, { level: 9 });
        const useDeflate = compressed.length < data.length;
        const method = useDeflate ? 8 : 0;
        const payload = useDeflate ? compressed : data;

        const lfh = Buffer.alloc(30 + nameBuf.length);
        lfh.writeUInt32LE(0x04034b50, 0);  // Local file header signature
        lfh.writeUInt16LE(20, 4);          // Version needed (2.0)
        lfh.writeUInt16LE(0x0800, 6);      // UTF-8 filename flag
        lfh.writeUInt16LE(method, 8);
        lfh.writeUInt16LE(dosTime, 10);
        lfh.writeUInt16LE(dosDate, 12);
        lfh.writeUInt32LE(crc, 14);
        lfh.writeUInt32LE(payload.length, 18);
        lfh.writeUInt32LE(data.length, 22);
        lfh.writeUInt16LE(nameBuf.length, 26);
        lfh.writeUInt16LE(0, 28);
        nameBuf.copy(lfh, 30);

        localParts.push(lfh, payload);

        const cdh = Buffer.alloc(46 + nameBuf.length);
        cdh.writeUInt32LE(0x02014b50, 0);  // Central directory signature
        cdh.writeUInt16LE(20, 4);          // Version made by
        cdh.writeUInt16LE(20, 6);          // Version needed
        cdh.writeUInt16LE(0x0800, 8);      // UTF-8 filename flag
        cdh.writeUInt16LE(method, 10);
        cdh.writeUInt16LE(dosTime, 12);
        cdh.writeUInt16LE(dosDate, 14);
        cdh.writeUInt32LE(crc, 16);
        cdh.writeUInt32LE(payload.length, 20);
        cdh.writeUInt32LE(data.length, 24);
        cdh.writeUInt16LE(nameBuf.length, 28);
        cdh.writeUInt16LE(0, 30);          // Extra len
        cdh.writeUInt16LE(0, 32);          // Comment len
        cdh.writeUInt16LE(0, 34);          // Disk start
        cdh.writeUInt16LE(0, 36);          // Internal attrs
        cdh.writeUInt32LE(0, 38);          // External attrs
        cdh.writeUInt32LE(offset, 42);     // Relative offset of local header
        nameBuf.copy(cdh, 46);

        centralParts.push(cdh);
        offset += lfh.length + payload.length;
    }

    const centralDir = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralDir.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localParts, centralDir, eocd]);
}

function verifyZip(zipBuf, expectedEntries, expectedVersion) {
    // Locate EOCD with exact comment-length boundary verification
    let eocdPos = -1;
    for (let i = zipBuf.length - 22; i >= Math.max(0, zipBuf.length - 65557); i--) {
        if (zipBuf.readUInt32LE(i) === 0x06054b50 &&
            i + 22 + zipBuf.readUInt16LE(i + 20) === zipBuf.length) {
            eocdPos = i;
            break;
        }
    }
    if (eocdPos < 0) throw new Error("Invalid ZIP: EOCD not found");
    const diskCount = zipBuf.readUInt16LE(eocdPos + 8);
    const count = zipBuf.readUInt16LE(eocdPos + 10);
    const cdSize = zipBuf.readUInt32LE(eocdPos + 12);
    const cdOffset = zipBuf.readUInt32LE(eocdPos + 16);
    if (diskCount !== expectedEntries.length || count !== expectedEntries.length) {
        throw new Error(`ZIP entry count ${diskCount}/${count} !== ${expectedEntries.length}`);
    }
    if (cdOffset + cdSize !== eocdPos) {
        throw new Error(`ZIP central directory bounds mismatch: cdOffset=${cdOffset} cdSize=${cdSize} eocdPos=${eocdPos}`);
    }

    const expectedByName = new Map(expectedEntries.map((e) => [e.name, e.data]));
    const seen = [];
    let pos = cdOffset;
    let manifestText = null;
    while (pos < cdOffset + cdSize) {
        if (pos + 46 > cdOffset + cdSize || zipBuf.readUInt32LE(pos) !== 0x02014b50) {
            throw new Error("Corrupt central directory entry");
        }
        const method = zipBuf.readUInt16LE(pos + 10);
        const cdCrc = zipBuf.readUInt32LE(pos + 16);
        const compSize = zipBuf.readUInt32LE(pos + 20);
        const uncompSize = zipBuf.readUInt32LE(pos + 24);
        const nameLen = zipBuf.readUInt16LE(pos + 28);
        const extraLen = zipBuf.readUInt16LE(pos + 30);
        const commentLen = zipBuf.readUInt16LE(pos + 32);
        const lfhOffset = zipBuf.readUInt32LE(pos + 42);
        const cdEntryEnd = pos + 46 + nameLen + extraLen + commentLen;
        if (cdEntryEnd > cdOffset + cdSize) throw new Error("Central directory entry exceeds bounds");
        const name = zipBuf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
        if (name.includes("\\")) throw new Error(`ZIP entry contains backslash: ${name}`);
        if (method !== 0 && method !== 8) throw new Error(`Unsupported ZIP method ${method} for ${name}`);
        const expectedBuf = expectedByName.get(name);
        if (!expectedBuf) throw new Error(`Unexpected ZIP entry: ${name}`);

        if (lfhOffset + 30 > cdOffset || zipBuf.readUInt32LE(lfhOffset) !== 0x04034b50) {
            throw new Error(`Invalid local file header for ${name}`);
        }
        const lfhMethod = zipBuf.readUInt16LE(lfhOffset + 8);
        const lfhCrc = zipBuf.readUInt32LE(lfhOffset + 14);
        const lfhCompSize = zipBuf.readUInt32LE(lfhOffset + 18);
        const lfhUncompSize = zipBuf.readUInt32LE(lfhOffset + 22);
        const lfhNameLen = zipBuf.readUInt16LE(lfhOffset + 26);
        const lfhExtraLen = zipBuf.readUInt16LE(lfhOffset + 28);
        const lfhName = zipBuf.subarray(lfhOffset + 30, lfhOffset + 30 + lfhNameLen).toString("utf8");
        if (lfhName !== name || lfhMethod !== method || lfhCrc !== cdCrc ||
            lfhCompSize !== compSize || lfhUncompSize !== uncompSize) {
            throw new Error(`Local/central header mismatch for ${name}`);
        }

        const dataStart = lfhOffset + 30 + lfhNameLen + lfhExtraLen;
        const dataEnd = dataStart + compSize;
        if (dataEnd > cdOffset) throw new Error(`Payload exceeds central directory offset for ${name}`);
        const raw = zipBuf.subarray(dataStart, dataEnd);
        const inflated = method === 8 ? zlib.inflateRawSync(raw) : raw;
        if (inflated.length !== uncompSize) throw new Error(`Size mismatch in ZIP for ${name}`);
        if ((zlib.crc32(inflated) >>> 0) !== cdCrc) throw new Error(`CRC32 mismatch in ZIP for ${name}`);
        if (!inflated.equals(expectedBuf)) throw new Error(`Byte content mismatch in ZIP for ${name}`);

        seen.push(name);
        if (name === "manifest.json") manifestText = inflated.toString("utf8");
        pos = cdEntryEnd;
    }

    if (pos !== cdOffset + cdSize || pos !== eocdPos) {
        throw new Error(`ZIP central directory end mismatch: pos=${pos} expected=${cdOffset + cdSize}`);
    }
    const expectedNames = expectedEntries.map((e) => e.name);
    if (JSON.stringify(seen) !== JSON.stringify(expectedNames)) {
        throw new Error(`ZIP entries mismatch: ${JSON.stringify(seen)}`);
    }
    const parsedManifest = JSON.parse(manifestText);
    if (parsedManifest.version !== expectedVersion || parsedManifest.manifest_version !== 3) {
        throw new Error(`ZIP manifest validation failed: ${manifestText}`);
    }
    return seen;
}

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
if (!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(manifest.version) || manifest.version !== pkg.version) {
    throw new Error(`Version mismatch: manifest=${manifest.version} package.json=${pkg.version}`);
}

const actionIcons = typeof manifest.action?.default_icon === "string"
    ? [manifest.action.default_icon]
    : Object.values(manifest.action?.default_icon || {});
const warResources = (manifest.web_accessible_resources || []).flatMap((entry) =>
    typeof entry === "string" ? [entry] : (entry?.resources || []),
);
const htmlRefs = [];
for (const rel of RUNTIME_ALLOWLIST) {
    if (!rel.endsWith(".html")) continue;
    const html = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const attrRe = /\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
    let m;
    while ((m = attrRe.exec(html))) {
        const rawRef = (m[1] ?? m[2] ?? "").trim();
        if (!rawRef || rawRef.startsWith("#")) continue;
        if (rawRef.includes("\\")) throw new Error(`HTML asset path contains backslash in ${rel}: ${rawRef}`);
        if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(rawRef)) {
            throw new Error(`External or scheme HTML asset reference disallowed in ${rel}: ${rawRef}`);
        }
        const cleanRef = rawRef.split(/[?#]/)[0];
        if (!cleanRef) continue;
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), cleanRef));
        if (resolved.startsWith("..") || path.posix.isAbsolute(resolved)) {
            throw new Error(`HTML asset escapes extension root in ${rel}: ${rawRef}`);
        }
        htmlRefs.push(resolved);
    }
}

const referenced = [
    manifest.background?.service_worker,
    manifest.action?.default_popup,
    ...actionIcons,
    manifest.options_page,
    manifest.options_ui?.page,
    ...(manifest.content_scripts || []).flatMap((cs) => [...(cs.js || []), ...(cs.css || [])]),
    ...warResources,
    ...Object.values(manifest.icons || {}),
    ...htmlRefs,
].filter(Boolean);

for (const ref of referenced) {
    if (ref.includes("\\")) throw new Error(`Manifest/HTML path contains backslash: ${ref}`);
    if (!RUNTIME_ALLOWLIST.includes(ref)) throw new Error(`Manifest/HTML references unallowlisted file: ${ref}`);
}

const distDir = path.join(ROOT, "dist");
const storeDir = path.join(distDir, "store");
const zipPath = path.join(distDir, `LeakVeil-Web-v${manifest.version}-store.zip`);

fs.rmSync(storeDir, { recursive: true, force: true });
fs.mkdirSync(storeDir, { recursive: true });
for (const fname of fs.readdirSync(distDir)) {
    if (/^LeakVeil-Web-v.*-store\.zip$/i.test(fname)) {
        fs.rmSync(path.join(distDir, fname), { force: true });
    }
}

const entries = [];
for (const rel of RUNTIME_ALLOWLIST) {
    const srcPath = path.join(ROOT, rel);
    if (!fs.existsSync(srcPath)) throw new Error(`Missing runtime file: ${rel}`);
    const dstPath = path.join(storeDir, rel);
    fs.mkdirSync(path.dirname(dstPath), { recursive: true });
    const data = fs.readFileSync(srcPath);
    fs.writeFileSync(dstPath, data);
    entries.push({ name: rel, data });
}

const zipBuf = buildZip(entries);
const verifiedEntries = verifyZip(zipBuf, entries, manifest.version);
fs.writeFileSync(zipPath, zipBuf);

console.log(`Packaged LeakVeil Web v${manifest.version}:`);
console.log(`  Unpacked: ${storeDir} (${verifiedEntries.length} runtime files)`);
console.log(`  Archive:  ${zipPath} (${zipBuf.length} bytes)`);
console.log(`  Entries:  ${verifiedEntries.join(", ")}`);
