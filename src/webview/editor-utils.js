/**
 * editor-utils.js — Pure functions and constants shared across EditorInstance(s).
 * No DOM dependencies, no closure state. Loaded before editor.js.
 */
(function() {
    'use strict';

    // ===== Lucide Icons (inline SVG) =====
    const LUCIDE_ICONS = {
        'undo': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/></svg>',
        'redo': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 7v6h-6"/><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3L21 13"/></svg>',
        'bold': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8"/></svg>',
        'italic': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="19" x2="10" y1="4" y2="4"/><line x1="14" x2="5" y1="20" y2="20"/><line x1="15" x2="9" y1="4" y2="20"/></svg>',
        'strikethrough': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 4H9a3 3 0 0 0-2.83 4"/><path d="M14 12a4 4 0 0 1 0 8H6"/><line x1="4" x2="20" y1="12" y2="12"/></svg>',
        'code': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/></svg>',
        'textColor': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h16"/><path d="m6 16 6-12 6 12"/><path d="M8 12h8"/></svg>',
        'heading1': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h8"/><path d="M4 18V6"/><path d="M12 18V6"/><path d="m17 12 3-2v8"/></svg>',
        'heading2': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h8"/><path d="M4 18V6"/><path d="M12 18V6"/><path d="M21 18h-4c0-4 4-3 4-6 0-1.5-2-2.5-4-1"/></svg>',
        'heading3': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h8"/><path d="M4 18V6"/><path d="M12 18V6"/><path d="M17.5 10.5c1.7-1 3.5 0 3.5 1.5a2 2 0 0 1-2 2"/><path d="M17 17.5c2 1.5 4 .3 4-1.5a2 2 0 0 0-2-2"/></svg>',
        'heading4': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 18V6"/><path d="M17 10v3a1 1 0 0 0 1 1h3"/><path d="M21 10v8"/><path d="M4 12h8"/><path d="M4 18V6"/></svg>',
        'heading5': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h8"/><path d="M4 18V6"/><path d="M12 18V6"/><path d="M17 13v-3h4"/><path d="M17 17.7c.4.2.8.3 1.3.3 1.5 0 2.7-1.1 2.7-2.5S19.8 13 18.3 13H17"/></svg>',
        'heading6': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h8"/><path d="M4 18V6"/><path d="M12 18V6"/><circle cx="19" cy="16" r="2"/><path d="M20 10c-2 2-3 3.5-3 6"/></svg>',
        'ul': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5h.01"/><path d="M3 12h.01"/><path d="M3 19h.01"/><path d="M8 5h13"/><path d="M8 12h13"/><path d="M8 19h13"/></svg>',
        'ol': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5h10"/><path d="M11 12h10"/><path d="M11 19h10"/><path d="M4 4h1v5"/><path d="M4 9h2"/><path d="M6.5 20H3.4c0-1 2.6-1.925 2.6-3.5a1.5 1.5 0 0 0-2.6-1.02"/></svg>',
        'task': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 5h8"/><path d="M13 12h8"/><path d="M13 19h8"/><path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/></svg>',
        'quote': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z"/><path d="M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z"/></svg>',
        'codeblock': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m10 9-3 3 3 3"/><path d="m14 15 3-3-3-3"/><rect x="3" y="3" width="18" height="18" rx="2"/></svg>',
        'hr': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/></svg>',
        'mermaid': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="18" r="3"/><circle cx="6" cy="18" r="3"/><path d="M12 2v4"/><path d="M6.8 15.2 12 6l5.2 9.2"/></svg>',
        'math': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 7V4H6l6 8-6 8h12v-3"/></svg>',
        'link': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
        'image': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>',
        'imageDir': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/></svg>',
        'table': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18"/><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/></svg>',
        'openOutline': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/></svg>',
        'openInTextEditor': '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M23.15 2.587L18.21.21a1.494 1.494 0 0 0-1.705.29l-9.46 8.63-4.12-3.128a.999.999 0 0 0-1.276.057L.327 7.261A1 1 0 0 0 .326 8.74L3.899 12 .326 15.26a1 1 0 0 0 .001 1.479L1.65 17.94a.999.999 0 0 0 1.276.057l4.12-3.128 9.46 8.63a1.492 1.492 0 0 0 1.704.29l4.942-2.377A1.5 1.5 0 0 0 24 20.06V3.939a1.5 1.5 0 0 0-.85-1.352zm-5.146 14.861L10.826 12l7.178-5.448v10.896z"/></svg>',
        'source': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M10 12.5 8 15l2 2.5"/><path d="m14 12.5 2 2.5-2 2.5"/></svg>',
        'copyPath': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
        // copy 系ボタンの「コピーした」表示（2 秒だけ出して copyPath 等の正典アイコンへ戻す）。
        // sidepanel copy-path / copy-inapp-link の 3 実装（editor.js / outliner.js）が同じものを使う
        'copied': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
        // Reveal in Finder（lucide folder-search）。md toolbar / sidepanel header / viewer toolbar で共通
        'revealInFinder': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.7 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v4.1"/><path d="m21 21-1.9-1.9"/><circle cx="17" cy="17" r="3"/></svg>',
        'add-col-left': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="7" height="13" x="3" y="8" rx="1"/><path d="m15 2-3 3-3-3"/><rect width="7" height="13" x="14" y="8" rx="1"/></svg>',
        'add-col-right': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="7" height="13" x="3" y="3" rx="1"/><path d="m9 22 3-3 3 3"/><rect width="7" height="13" x="14" y="3" rx="1"/></svg>',
        'del-col': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
        'add-row-above': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="13" height="7" x="8" y="3" rx="1"/><path d="m2 9 3 3-3 3"/><rect width="13" height="7" x="8" y="14" rx="1"/></svg>',
        'add-row-below': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="13" height="7" x="3" y="3" rx="1"/><path d="m22 15-3-3 3-3"/><rect width="13" height="7" x="3" y="14" rx="1"/></svg>',
        'del-row': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
        'align-left': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 5H3"/><path d="M15 12H3"/><path d="M17 19H3"/></svg>',
        'align-center': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 5H3"/><path d="M17 12H7"/><path d="M19 19H5"/></svg>',
        'align-right': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 5H3"/><path d="M21 12H9"/><path d="M21 19H7"/></svg>',
        'addPage': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M9 15h6"/><path d="M12 12v6"/></svg>',
        // spec 20261208-1235-canvas-as-attachment D6: Cmd+/ の「キャンバス: キャンバスを足す」（ツリーのキャンバスのアイコンと同じ形 — 枠の中に付箋 2 枚と矢印）
        'addCanvas': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><rect x="6.5" y="6.5" width="4.5" height="4.5" rx="0.5"/><rect x="13" y="13" width="4.5" height="4.5" rx="0.5"/><path d="M11 9h3.5a1 1 0 0 1 1 1v3"/></svg>',
        'translate': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/></svg>',
        'translateLang': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/></svg>',
        'navigateBack': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>',
        'navigateForward': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>',
        'attachments': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 17.93 8.8l-8.58 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>',
    };

    // ===== Language Constants =====
    const SUPPORTED_LANGUAGES = [
        'mermaid', 'math',
        'javascript', 'typescript', 'python', 'json', 'bash', 'shell', 'css', 'html', 'xml',
        'sql', 'java', 'go', 'rust', 'yaml', 'markdown', 'c', 'cpp', 'csharp', 'php',
        'ruby', 'swift', 'kotlin', 'dockerfile', 'plaintext'
    ];

    const LANGUAGE_ALIASES = {
        'js': 'javascript', 'ts': 'typescript', 'py': 'python', 'sh': 'bash', 'zsh': 'bash',
        'htm': 'html', 'yml': 'yaml', 'md': 'markdown', 'c++': 'cpp', 'c#': 'csharp',
        'cs': 'csharp', 'rb': 'ruby', 'docker': 'dockerfile', 'text': 'plaintext', 'txt': 'plaintext'
    };

    // ===== Pre-compiled Regex Patterns =====
    const REGEX = {
        heading: /^(#{1,6}) (.*)$/,
        hr: /^(---|\*\*\*|___)$/,
        task: /^(\s*)[-*+] \[([ xX])\] (.*)$/,
        ul: /^(\s*)[-*+] (.*)$/,
        ol: /^(\s*)(\d+)\. (.*)$/,
        quote: /^> (.*)$/,
        codeBlock: /^(\`{3,}|~{3,})(.*)$/,
        brTag: /&lt;br&gt;/gi,
        image: /!\[([^\]]*)\]\(([^)]+)\)/g,
        link: /\[([^\]]+)\]\(([^)]+)\)/g,
        boldItalicAsterisk: /\*\*\*(.+?)\*\*\*/g,
        boldItalicUnderscore: /(^|[^\w])___([^_]+)___([^\w]|$)/g,
        boldAsterisk: /\*\*(.+?)\*\*/g,
        boldUnderscore: /(^|[^\w])__([^_]+)__([^\w]|$)/g,
        italicAsterisk: /\*(.+?)\*/g,
        italicUnderscore: /(^|[^\w])_([^_]+)_([^\w]|$)/g,
        strikethrough: /~~(.+?)~~/g,
        inlineCode: /\`([^\`]+)\`/g
    };

    // ===== Pure Functions =====

    function escapeHtml(text) {
        const escapeMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
        return text.replace(/[&<>]/g, char => escapeMap[char]);
    }

    function normalizeBlockHtml(html) {
        return html
            .replace(/\s+/g, ' ')
            .replace(/>\s+</g, '><')
            .replace(/\s*contenteditable="[^"]*"/g, '')
            .trim();
    }

    // Parse inline code spans according to CommonMark spec
    function parseInlineCode(text, placeholders, getNextIndex) {
        var result = '';
        var i = 0;

        while (i < text.length) {
            if (text[i] === '`') {
                var openStart = i;
                while (i < text.length && text[i] === '`') { i++; }
                var openLen = i - openStart;

                var contentStart = i;
                var found = false;

                while (i < text.length) {
                    if (text[i] === '`') {
                        var closeStart = i;
                        while (i < text.length && text[i] === '`') { i++; }
                        var closeLen = i - closeStart;

                        if (closeLen === openLen) {
                            var content = text.substring(contentStart, closeStart);
                            if (content.startsWith(' ') && content.endsWith(' ') && content.length > 1) {
                                content = content.slice(1, -1);
                            }
                            var codeHtml = '<code>' + content + '</code>';
                            var placeholder = '\x00CODE' + getNextIndex() + '\x00';
                            // source = 印に置き換えた元の文字（バッククォートごと）。リンクの URL・画像の alt のように
                            // <code> にしない所へは元の文字で戻す（editor.js parseInline — 2026-12-16）
                            placeholders.push({ placeholder: placeholder, html: codeHtml, source: text.substring(openStart, i) });
                            result += placeholder;
                            found = true;
                            break;
                        }
                    } else {
                        i++;
                    }
                }

                if (!found) {
                    result += text.substring(openStart, i);
                }
            } else {
                result += text[i];
                i++;
            }
        }

        return result;
    }

    // コードブロックの囲みの列。中のいちばん長い列より 1 つ長く（3 つ以上）。言語に ` があれば ~ の列で囲む（CommonMark — ` の列の後ろに
    // ` がある行は囲みの開きではない。md の読み取り（正典 codeFenceOpen）も同じなので、``` で書くと開き直したときにコードブロックで
    // なくなる — 2026-12-17）
    function getCodeFence(content, lang) {
        var ch = (lang && String(lang).indexOf('`') !== -1) ? '~' : '`';
        var runMatches = content.match(ch === '~' ? /~+/g : /\`+/g);
        var maxRun = 0;
        if (runMatches) {
            for (var k = 0; k < runMatches.length; k++) {
                if (runMatches[k].length > maxRun) {
                    maxRun = runMatches[k].length;
                }
            }
        }
        var fenceLength = Math.max(3, maxRun + 1);
        return ch.repeat(fenceLength);
    }

    // インラインのコードの書き出し。中に ` があれば、中の ` の列のどれとも長さの違う、いちばん短い列で囲む
    // （CommonMark — 閉じは開きと同じ長さの列だけ。parseInlineCode も同じ）。前後に空白を 1 つずつ足す（読むときに 1 つずつ落とす）。
    // 前は「いちばん長い列 + 2」で囲み、` を 1 つ含むコード（`` `x` を使う ``）を ``` で書いていた。行の頭の ``` はコードブロックの印なので、
    // 段落の頭のそのコードは開き直すとコードブロックになっていた（2026-12-16）。今は 1 つ・2 つで囲めないのは中に ` と `` の両方が
    // あるときだけ（そのときは 3 つ以上 — 行の頭なら今もコードブロックの印と同じ形になる）
    function wrapInlineCode(content) {
        var backtickMatches = content.match(/`+/g);
        if (!backtickMatches) {
            return '`' + content + '`';
        }
        var usedLengths = {};
        for (var k = 0; k < backtickMatches.length; k++) {
            usedLengths[backtickMatches[k].length] = true;
        }
        var fenceLength = 1;
        while (usedLengths[fenceLength]) { fenceLength++; }

        var fence = '`'.repeat(fenceLength);
        return fence + ' ' + content + ' ' + fence;
    }

    // ===== 太字・斜体の * の組み方（2026-12-17）=====
    // CommonMark の組み方（process emphasis — 閉じの印から近い開きを探す・中側の印から使う・3 の倍数の決まり）で * の列を <strong> / <em> に
    // する。editor.js parseInline が、前の読み取り（*** → ** → * の順の正規表現）が書き出しと同じ md に戻らない行（***x**y* — 斜体の中の太字が
    // 同じ所で始まる・1 行に *** が 2 つある行）だけに使う（どちらを使うかは parseInline が決める）。
    // 印の左右（left / right-flanking）は CommonMark のとおり。どちらでもない列（両側が空白など）は開きにも閉じにもなれる（前の読み取りは
    // 空白に関わらず組にしていた — 書き出しの `**a **` も読めるように）。
    // 入力は parseInline の途中の html（escape 済み・コード / リンク / 画像 / 色は \x00…\x00 の印・<br>）。印は文字 1 つ（英字と同じ）、<br> は空白
    var EMPHASIS_PUNCT_RE = /[\p{P}\p{S}]/u;
    function emphasizeAsteriskRuns(html) {
        if (html.indexOf('*') === -1) { return html; }
        // 1. 文字の塊・* の列
        var nodes = [];
        var buf = '';
        var i = 0;
        while (i < html.length) {
            var ch = html.charAt(i);
            if (ch === '*') {
                var j = i;
                while (j < html.length && html.charAt(j) === '*') { j++; }
                if (buf) { nodes.push({ t: 'text', s: buf }); buf = ''; }
                nodes.push({ t: 'delim', n: j - i, orig: j - i, start: i, end: j });
                i = j;
                continue;
            }
            if (ch === '\x00') {
                var close = html.indexOf('\x00', i + 1);
                if (close === -1) { buf += html.slice(i); break; }
                buf += html.slice(i, close + 1);
                i = close + 1;
                continue;
            }
            buf += ch;
            i++;
        }
        if (buf) { nodes.push({ t: 'text', s: buf }); }
        // 2. 列の左右の文字 → 開き / 閉じになれるか
        var classOf = function (c) {
            if (/\s/.test(c)) { return 'ws'; }
            return EMPHASIS_PUNCT_RE.test(c) ? 'punct' : 'other';
        };
        var before = function (at) {
            if (at <= 0) { return 'ws'; }
            if (html.charAt(at - 1) === '\x00') { return 'other'; }
            if (html.slice(at - 4, at) === '<br>') { return 'ws'; }
            var lo = html.charCodeAt(at - 1);
            return classOf((lo >= 0xDC00 && lo <= 0xDFFF && at >= 2) ? html.slice(at - 2, at) : html.charAt(at - 1));
        };
        var after = function (at) {
            if (at >= html.length) { return 'ws'; }
            if (html.charAt(at) === '\x00') { return 'other'; }
            if (html.slice(at, at + 4) === '<br>') { return 'ws'; }
            return classOf(String.fromCodePoint(html.codePointAt(at)));
        };
        var stack = [];
        for (var d = 0; d < nodes.length; d++) {
            var nd = nodes[d];
            if (nd.t !== 'delim') { continue; }
            var b = before(nd.start);
            var a = after(nd.end);
            var lf = a !== 'ws' && (a !== 'punct' || b === 'ws' || b === 'punct');
            var rf = b !== 'ws' && (b !== 'punct' || a === 'ws' || a === 'punct');
            nd.canOpen = lf || !rf;
            nd.canClose = rf || !lf;
            stack.push(nd);
        }
        // 3. 閉じの列ごとに、近い開きの列と組にする（中側の印から 2 つ = 太字・1 つ = 斜体）
        var ci = 0;
        while (ci < stack.length) {
            var closer = stack[ci];
            if (!closer.canClose || closer.n === 0) { ci++; continue; }
            var found = -1;
            for (var oi = ci - 1; oi >= 0; oi--) {
                var op = stack[oi];
                if (!op.canOpen || op.n === 0) { continue; }
                var oddMatch = (closer.canOpen || op.canClose) && closer.orig % 3 !== 0 && (op.orig + closer.orig) % 3 === 0;
                if (!oddMatch) { found = oi; break; }
            }
            if (found < 0) {
                if (!closer.canOpen) { stack.splice(ci, 1); } else { ci++; }
                continue;
            }
            var opener = stack[found];
            var use = (closer.n >= 2 && opener.n >= 2) ? 2 : 1;
            opener.n -= use;
            closer.n -= use;
            var from = nodes.indexOf(opener);
            var to = nodes.indexOf(closer);
            var inner = nodes.splice(from + 1, to - from - 1);
            nodes.splice(from + 1, 0, { t: use === 2 ? 'strong' : 'em', kids: inner });
            stack.splice(found + 1, ci - found - 1);   // 間の列は文字のまま
            ci = found + 1;
            if (opener.n === 0) { stack.splice(found, 1); ci--; }
            if (closer.n === 0) { stack.splice(ci, 1); }
        }
        var render = function (list) {
            var out = '';
            for (var r = 0; r < list.length; r++) {
                var x = list[r];
                if (x.t === 'text') { out += x.s; }
                else if (x.t === 'delim') { out += new Array(x.n + 1).join('*'); }
                else { out += '<' + x.t + '>' + render(x.kids) + '</' + x.t + '>'; }
            }
            return out;
        };
        return render(nodes);
    }

    // Strip vscode-resource URI prefix from image paths
    function cleanImageSrc(src) {
        if (!src) return '';
        src = src.replace(/^https:\/\/file\+\.vscode-resource\.vscode-cdn\.net/, '');
        src = src.replace(/^https:\/\/file%2B\.vscode-resource\.vscode-cdn\.net/, '');
        if (src.startsWith('data:')) return '';
        return src;
    }

    function getHighlightPatterns(lang) {
        var patterns = [];

        var addCommon = function() {
            patterns.push({ regex: /"(?:[^"\\]|\\.)*"/g, className: 'hljs-string' });
            patterns.push({ regex: /'(?:[^'\\]|\\.)*'/g, className: 'hljs-string' });
            patterns.push({ regex: /\b\d+(\.\d+)?\b/g, className: 'hljs-number' });
        };

        switch (lang) {
            case 'javascript':
            case 'typescript':
                patterns.push({ regex: /\/\/.*$/gm, className: 'hljs-comment' });
                patterns.push({ regex: /\/\*[\s\S]*?\*\//g, className: 'hljs-comment' });
                addCommon();
                patterns.push({ regex: /`(?:[^`\\]|\\.)*`/g, className: 'hljs-string' });
                patterns.push({ regex: /\b(const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|this|class|extends|import|export|from|default|async|await|try|catch|finally|throw|typeof|instanceof|in|of|null|undefined|true|false)\b/g, className: 'hljs-keyword' });
                patterns.push({ regex: /\b(console|document|window|Array|Object|String|Number|Boolean|Promise|Map|Set|JSON|Math|Date|RegExp|Error)\b/g, className: 'hljs-built_in' });
                break;
            case 'python':
                patterns.push({ regex: /#.*$/gm, className: 'hljs-comment' });
                patterns.push({ regex: /"""[\s\S]*?"""/g, className: 'hljs-string' });
                patterns.push({ regex: /'''[\s\S]*?'''/g, className: 'hljs-string' });
                addCommon();
                patterns.push({ regex: /\b(def|class|return|if|elif|else|for|while|break|continue|pass|import|from|as|try|except|finally|raise|with|lambda|yield|global|nonlocal|True|False|None|and|or|not|in|is)\b/g, className: 'hljs-keyword' });
                patterns.push({ regex: /\b(print|len|range|str|int|float|list|dict|set|tuple|bool|type|isinstance|hasattr|getattr|setattr|open|input|super|self)\b/g, className: 'hljs-built_in' });
                break;
            case 'json':
                addCommon();
                patterns.push({ regex: /"[^"]*"(?=\s*:)/g, className: 'hljs-attr' });
                patterns.push({ regex: /\b(true|false|null)\b/g, className: 'hljs-literal' });
                break;
            case 'bash':
            case 'shell':
                patterns.push({ regex: /#.*$/gm, className: 'hljs-comment' });
                addCommon();
                patterns.push({ regex: /\b(if|then|else|elif|fi|for|while|do|done|case|esac|function|return|exit|echo|cd|ls|rm|cp|mv|mkdir|chmod|chown|grep|sed|awk|cat|head|tail|find|xargs|export|source|alias)\b/g, className: 'hljs-keyword' });
                patterns.push({ regex: /\$[a-zA-Z_][a-zA-Z0-9_]*/g, className: 'hljs-built_in' });
                patterns.push({ regex: /\$\{[^}]+\}/g, className: 'hljs-built_in' });
                break;
            case 'css':
                patterns.push({ regex: /\/\*[\s\S]*?\*\//g, className: 'hljs-comment' });
                addCommon();
                patterns.push({ regex: /[.#][a-zA-Z_][a-zA-Z0-9_-]*/g, className: 'hljs-selector' });
                patterns.push({ regex: /[a-z-]+(?=\s*:)/g, className: 'hljs-property' });
                patterns.push({ regex: /@[a-z-]+/g, className: 'hljs-keyword' });
                break;
            case 'html':
            case 'xml':
                patterns.push({ regex: /<!--[\s\S]*?-->/g, className: 'hljs-comment' });
                addCommon();
                patterns.push({ regex: /&lt;\/?[a-zA-Z][a-zA-Z0-9]*(?=[\s&gt;])/g, className: 'hljs-tag' });
                patterns.push({ regex: /[a-zA-Z-]+(?==)/g, className: 'hljs-attr' });
                break;
            case 'sql':
                patterns.push({ regex: /--.*$/gm, className: 'hljs-comment' });
                patterns.push({ regex: /\/\*[\s\S]*?\*\//g, className: 'hljs-comment' });
                addCommon();
                patterns.push({ regex: /\b(SELECT|FROM|WHERE|AND|OR|NOT|IN|LIKE|ORDER|BY|GROUP|HAVING|JOIN|LEFT|RIGHT|INNER|OUTER|ON|AS|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|INDEX|DROP|ALTER|ADD|COLUMN|PRIMARY|KEY|FOREIGN|REFERENCES|NULL|DEFAULT|UNIQUE|CHECK|CONSTRAINT)\b/gi, className: 'hljs-keyword' });
                patterns.push({ regex: /\b(COUNT|SUM|AVG|MIN|MAX|COALESCE|NULLIF|CAST|CONVERT|SUBSTRING|CONCAT|UPPER|LOWER|TRIM|LENGTH)\b/gi, className: 'hljs-built_in' });
                break;
            case 'java':
            case 'csharp':
            case 'cpp':
            case 'c':
                patterns.push({ regex: /\/\/.*$/gm, className: 'hljs-comment' });
                patterns.push({ regex: /\/\*[\s\S]*?\*\//g, className: 'hljs-comment' });
                addCommon();
                patterns.push({ regex: /\b(public|private|protected|static|final|abstract|class|interface|extends|implements|new|return|if|else|for|while|do|switch|case|break|continue|try|catch|finally|throw|throws|void|int|long|float|double|boolean|char|byte|short|string|var|const|null|true|false|this|super|import|package|using|namespace)\b/g, className: 'hljs-keyword' });
                patterns.push({ regex: /\b(String|Integer|Long|Float|Double|Boolean|Object|List|Map|Set|Array|ArrayList|HashMap|HashSet)\b/g, className: 'hljs-type' });
                break;
            case 'go':
                patterns.push({ regex: /\/\/.*$/gm, className: 'hljs-comment' });
                patterns.push({ regex: /\/\*[\s\S]*?\*\//g, className: 'hljs-comment' });
                addCommon();
                patterns.push({ regex: /\b(package|import|func|return|if|else|for|range|switch|case|default|break|continue|go|defer|chan|select|type|struct|interface|map|var|const|nil|true|false|make|new|len|cap|append|copy|delete|panic|recover)\b/g, className: 'hljs-keyword' });
                patterns.push({ regex: /\b(string|int|int8|int16|int32|int64|uint|uint8|uint16|uint32|uint64|float32|float64|bool|byte|rune|error)\b/g, className: 'hljs-type' });
                break;
            case 'rust':
                patterns.push({ regex: /\/\/.*$/gm, className: 'hljs-comment' });
                patterns.push({ regex: /\/\*[\s\S]*?\*\//g, className: 'hljs-comment' });
                addCommon();
                patterns.push({ regex: /\b(fn|let|mut|const|static|if|else|match|loop|while|for|in|break|continue|return|struct|enum|impl|trait|type|pub|mod|use|crate|self|super|where|async|await|move|ref|true|false|Some|None|Ok|Err)\b/g, className: 'hljs-keyword' });
                patterns.push({ regex: /\b(i8|i16|i32|i64|i128|u8|u16|u32|u64|u128|f32|f64|bool|char|str|String|Vec|Option|Result|Box|Rc|Arc)\b/g, className: 'hljs-type' });
                patterns.push({ regex: /[a-z_]+!/g, className: 'hljs-built_in' });
                break;
            case 'yaml':
                patterns.push({ regex: /#.*$/gm, className: 'hljs-comment' });
                addCommon();
                patterns.push({ regex: /^[a-zA-Z_][a-zA-Z0-9_-]*(?=:)/gm, className: 'hljs-attr' });
                patterns.push({ regex: /\b(true|false|null|yes|no|on|off)\b/gi, className: 'hljs-literal' });
                break;
            default:
                return null;
        }

        return patterns;
    }

    // ===== Paste 時のファイルパス判定（FR-PA-01） =====
    // 貼り付け plain text が「拡張子付きファイルパス」なら {path, base, isImage} を返す。
    // URL 貼り付けの autolink（editor.js の _insertPastedMarkdown）と同じ経路で、パスもリンク/画像化するための判定。
    // 誤検知を抑えるため: 空白なし単一トークン / 拡張子必須 / Windows パス（C:\ / バックスラッシュ）は除外 / URL は別経路。
    var PASTE_IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif'];
    function classifyPastedPath(text) {
        var t = (text || '').trim();
        if (!t || /\s/.test(t)) return null;                 // 空白含み（複数語）は除外
        if (/^https?:\/\//i.test(t)) return null;            // URL は別経路（保険）
        if (/^[a-zA-Z]:[\\/]/.test(t)) return null;          // Windows ドライブパス除外
        if (t.indexOf('\\') >= 0) return null;               // バックスラッシュ除外（Windows/エスケープ回避）
        // 絶対（/ or ~/）or 相対（./ ../ or seg/seg）
        var isAbs = t.charAt(0) === '/' || t.slice(0, 2) === '~/';
        var isRel = t.slice(0, 2) === './' || t.slice(0, 3) === '../' || /^[^/]+\/[^/]/.test(t);
        if (!isAbs && !isRel) return null;
        var m = t.match(/\.([A-Za-z0-9]+)$/);                // 末尾拡張子必須（誤検知回避の要）
        if (!m) return null;
        var ext = m[1].toLowerCase();
        var base = t.slice(t.lastIndexOf('/') + 1);
        return { path: t, base: base, isImage: PASTE_IMAGE_EXTS.indexOf(ext) >= 0 };
    }

    // ===== Normalize multi-line table cells =====
    // Handles two cases of malformed table markdown:
    // 1. Flattened tables: entire table on one line with | <br> | as row separators
    // 2. Broken rows: cell content contains raw newlines splitting a row across lines
    function normalizeMultiLineTableCells(text) {
        // Step 1: De-flatten tables where | <br> | is used as row separator
        // (e.g., Notion exports flatten all rows into one line: `| h1 | <br> | --- | <br> | c1 |`).
        //
        // BUG-FIX: 旧実装は単純に `\|\s*<br>\s*(?=\|)` を全文 replace していたため、
        //   `| <br> | <br> |` のような **正当な空 cell 行** も誤って row 分割してしまい、
        //   table が壊れる症状があった。
        //
        //   修正: line ごとに処理 → 「flattened table」判定の signal は「同 line 内に
        //   `| <br> | --- |` (header→sep の `<br>` 区切り) パターンを含む」こと。
        //   通常の多行 markdown table の `| <br> |` cell は separator を伴わないので影響なし。
        text = text.split('\n').map(function(line) {
            // Heuristic: a flattened Notion table has `| <br> ` immediately followed by
            // a separator-cell signature `| --- |` somewhere on the SAME line.
            if (/\|\s*<br>\s*\|\s*:?-{3,}:?/i.test(line)) {
                return line.replace(/\|\s*<br>\s*(?=\|)/gi, '|\n');
            }
            return line;
        }).join('\n');

        // Step 2: Remove orphaned separator rows created by de-flattening
        // After de-flatten, the source may have an extra separator row with wrong column count
        var lines = text.split('\n');
        var result = [];
        var separatorSeen = false;
        var inTable = false;

        for (var i = 0; i < lines.length; i++) {
            var trimmed = lines[i].trim();
            var isTableRow = trimmed.charAt(0) === '|' && trimmed.charAt(trimmed.length - 1) === '|' && trimmed.length > 2;

            if (isTableRow) {
                // Check if this is a separator row (all cells are ---)
                var isSep = false;
                var inner = trimmed.slice(1, -1);
                var cells = inner.split('|');
                if (cells.length > 0) {
                    isSep = true;
                    for (var c = 0; c < cells.length; c++) {
                        if (!/^\s*:?-+:?\s*$/.test(cells[c])) {
                            isSep = false;
                            break;
                        }
                    }
                }

                if (isSep) {
                    if (separatorSeen && inTable) {
                        // Duplicate separator in same table block - skip
                        continue;
                    }
                    separatorSeen = true;
                }
                inTable = true;
            } else {
                inTable = false;
                separatorSeen = false;
            }

            result.push(lines[i]);
        }

        // Step 3: Join broken table rows (lines starting with | but not ending with |)
        lines = result;
        result = [];
        var i2 = 0;

        while (i2 < lines.length) {
            var trimmed2 = lines[i2].trimEnd();

            if (trimmed2.length > 1 && trimmed2.charAt(0) === '|' && trimmed2.charAt(trimmed2.length - 1) !== '|') {
                var combined = trimmed2;
                var j = i2 + 1;
                var found = false;
                var maxJoin = 50;

                while (j < lines.length && (j - i2) <= maxJoin) {
                    var nextTrimmed = lines[j].trimEnd();

                    if (nextTrimmed === '') {
                        combined += '<br>';
                        j++;
                        continue;
                    }

                    combined += '<br>' + nextTrimmed;
                    j++;

                    if (nextTrimmed.charAt(nextTrimmed.length - 1) === '|') {
                        found = true;
                        break;
                    }
                }

                if (found) {
                    combined = combined.replace(/(<br>)+/g, '<br>');
                    result.push(combined);
                    i2 = j;
                } else {
                    result.push(lines[i2]);
                    i2++;
                }
            } else {
                result.push(lines[i2]);
                i2++;
            }
        }

        return result.join('\n');
    }

    /**
     * v10: Normalize AWS Translate output to restore broken MD syntax.
     * AWS Translate does NOT preserve Markdown — it translates the raw text and mangles syntax:
     *   `- [text](url)` → `-[訳] (url)`  (lost space after dash, added space before paren)
     *   `# Heading`     → `#見出し`       (lost space after hash)
     *   `1. Item`       → `1.アイテム`    (lost space after period)
     * Re-apply these spaces so the markdown renderer recognizes the structures.
     */
    function normalizeTranslatedMarkdown(md) {
        if (!md) return md;
        return md
            // `] (url)` → `](url)`   — link bracket→paren spacing
            .replace(/\]\s+\(/g, '](')
            // line-start `-[` / `*[` / `+[` → `- [` — bullet before link
            .replace(/^([-*+])\[/gm, '$1 [')
            // line-start `-word` / `*word` / `+word` → `- word` — bullet before text
            // only when followed by a non-bullet, non-space char (avoid `---` hr, `**bold**`)
            .replace(/^([-*+])([^\s\-*+\[])/gm, '$1 $2')
            // line-start `1.text` / `12.text` → `1. text` — ordered list
            .replace(/^(\d+)\.(?=\S)/gm, '$1. ')
            // line-start `#text` / `##text` … → `# text` — heading
            .replace(/^(#{1,6})(?=\S)/gm, '$1 ');
    }

    // ===== Caret scroll-follow (TASK-11 bug fix 2026-07-24) =====
    // Pure: caret rect と scroll owner rect から owner.scrollTop の増減量を返す。
    // caret が owner 上端より上 → 負（上へ）、下端より下 → 正（下へ）、可視域内 → 0。
    // owner-rect ベースにすることで祖先スクロールコンテナ（.editor-wrapper）でも up/down 対称に追従する
    // （旧実装は window.innerHeight 基準 + scrollIntoView nearest で ↑非対称だった）。
    function computeCaretScrollDelta(caretRect, ownerRect, margin) {
        margin = margin || 0;
        if (!caretRect || !ownerRect) return 0;
        if (caretRect.top < ownerRect.top) {
            return caretRect.top - ownerRect.top - margin;
        }
        if (caretRect.bottom > ownerRect.bottom) {
            return caretRect.bottom - ownerRect.bottom + margin;
        }
        return 0;
    }

    // ===== List paste: single line → plain text (2026-09-04 ユーザー裁定) =====
    /**
     * 1 行の markdown から**先頭のブロックマーカー**を剥がして「普通のテキスト」にする。
     * リスト項目内で 1 行を paste したときだけ使う（別リストの行 `- foo` / 見出し `# foo` / 引用 `> foo` /
     * 番号付き `1. foo` / チェックボックス `- [ ] foo` を、新規 li や h1 ブロックにせず caret 位置へ inline 挿入するため）。
     *
     * - 先頭のインデント / 引用 `>`（多重可）/ 見出し `#…` / リスト `-*+` `1.` `1)` / チェックボックス `[ ]` `[x]` を順に剥がす
     * - 見出しの閉じ `#`（` ## Title ##`）も落とす
     * - 複数行はそのまま返す（呼び出し側が判定する契約だが、保険として無変更）
     * - inline 記法（`**bold**` / `[link](url)` / `` `code` ``）は触らない
     */
    function stripLeadingBlockMarker(line) {
        if (typeof line !== 'string' || line.indexOf('\n') >= 0) return line;
        var s = line.replace(/^[ \t]+/, '');
        var prev;
        do {
            prev = s;
            s = s.replace(/^>[ \t]?/, '');                          // blockquote（多重）
        } while (s !== prev);
        s = s.replace(/^[ \t]+/, '');
        s = s.replace(/^(?:[-*+]|\d+[.)])[ \t]+/, '');              // bullet / ordered
        s = s.replace(/^\[(?: |x|X)\][ \t]+/, '');                  // task checkbox
        var h = /^#{1,6}[ \t]+(.*)$/.exec(s);
        if (h) { s = h[1].replace(/[ \t]+#+[ \t]*$/, ''); }         // ATX heading（閉じ # も落とす）
        return s.trim();
    }

    /**
     * paste された markdown が「実質 1 行」なら、ブロックマーカーを剥がした普通のテキストを返す。1 行でなければ null。
     * - 前後の空行は無視する
     * - setext 見出し（`Title\n=====` / `Title\n-----`）は turndown 既定の見出し形式なので 1 行として扱う
     *   （`<h1>` を paste するとこの 2 行形になり、素朴な `\n` 判定ではブロック扱いになってしまう）
     */
    function toPlainSingleLine(md) {
        if (typeof md !== 'string') return null;
        var t = md.replace(/^\n+/, '').replace(/\n+$/, '');
        var setext = /^([^\n]+)\n[ \t]*(?:=+|-+)[ \t]*$/.exec(t);
        if (setext) { t = setext[1]; }
        if (t.indexOf('\n') >= 0) return null;
        return stripLeadingBlockMarker(t);
    }

    // ===== Export =====
    window.__editorUtils = {
        stripLeadingBlockMarker: stripLeadingBlockMarker,
        toPlainSingleLine: toPlainSingleLine,
        computeCaretScrollDelta: computeCaretScrollDelta,
        LUCIDE_ICONS: LUCIDE_ICONS,
        SUPPORTED_LANGUAGES: SUPPORTED_LANGUAGES,
        LANGUAGE_ALIASES: LANGUAGE_ALIASES,
        REGEX: REGEX,
        escapeHtml: escapeHtml,
        normalizeBlockHtml: normalizeBlockHtml,
        parseInlineCode: parseInlineCode,
        getCodeFence: getCodeFence,
        wrapInlineCode: wrapInlineCode,
        emphasizeAsteriskRuns: emphasizeAsteriskRuns,
        cleanImageSrc: cleanImageSrc,
        getHighlightPatterns: getHighlightPatterns,
        normalizeMultiLineTableCells: normalizeMultiLineTableCells,
        normalizeTranslatedMarkdown: normalizeTranslatedMarkdown,
        classifyPastedPath: classifyPastedPath
    };
})();
