/**
 * The release build of the desktop app (npm run build:app-dir / build:mac): package.json "build", with
 * the app's version taken from the extension's package.json — the app ships the extension's own code,
 * so both carry one version and only the extension's is bumped. The E2E build
 * (electron-builder.e2e.config.js) starts from this one.
 *
 * Files on their own (spec 20261217-1248-desktop-standalone-files D3 — the user confirmed): Finder lists Fractal under
 * "Open With" for .md / .markdown, .out and .canvas (Info.plist CFBundleDocumentTypes: role Editor, LSHandlerRank
 * Alternate — never the default app: md has its editors, .canvas is also Obsidian's, .out is also a program's output
 * such as a.out). The claims are by extension, so they hold whatever type another app declares for it. .out and .canvas
 * have no system type: UTImportedTypeDeclarations gives them one (imported — any app that exports a type for them wins).
 */
const pkg = require('./package.json');
const ext = require('../package.json');

/** D3: the documents Fractal can open (CFBundleDocumentTypes) */
const fileAssociations = [
    { ext: ['md', 'markdown'], name: 'Markdown Document', role: 'Editor', rank: 'Alternate' },
    { ext: ['out'], name: 'Fractal Outline', role: 'Editor', rank: 'Alternate' },
    { ext: ['canvas'], name: 'Fractal Canvas', role: 'Editor', rank: 'Alternate' },
];

/** D3: the types of .out / .canvas (JSON files) — imported, not exported: Fractal does not claim to own them */
const importedTypes = [
    {
        UTTypeIdentifier: 'com.imaken.fractal.outline',
        UTTypeDescription: 'Fractal Outline',
        UTTypeConformsTo: ['public.json'],
        UTTypeTagSpecification: { 'public.filename-extension': ['out'] },
    },
    {
        UTTypeIdentifier: 'com.imaken.fractal.canvas',
        UTTypeDescription: 'Fractal Canvas',
        UTTypeConformsTo: ['public.json'],
        UTTypeTagSpecification: { 'public.filename-extension': ['canvas'] },
    },
];

module.exports = {
    ...pkg.build,
    extraMetadata: { ...(pkg.build.extraMetadata || {}), version: ext.version },
    fileAssociations,
    mac: {
        ...pkg.build.mac,
        extendInfo: { ...((pkg.build.mac && pkg.build.mac.extendInfo) || {}), UTImportedTypeDeclarations: importedTypes },
    },
};
