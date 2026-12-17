/**
 * standalone-new-file — the content of a new .out / .canvas made on its own (outside a note): VS Code's
 * fractal.newOutliner / fractal.newCanvas and the desktop app's File > New File (which passes the place it asked for with
 * the save panel to the same commands — spec 20261217-1248-desktop-standalone-files D4). One maker for both, so a file
 * made in either opens the same way.
 */

/**
 * A new standalone outline: no node yet (the outliner adds the first empty line when it opens — L-20261109-new-out-node-format),
 * and the Notes naming for its assets — pageDir ./<basename>, fileDir ./<basename>/files, imageDir ./<basename>/images —
 * so every page / image / file of it sits under <basename>/ (a self-contained structure).
 */
export function newOutlinerFileText(basename: string): string {
    return JSON.stringify({
        version: 1,
        pageDir: `./${basename}`,
        fileDir: `./${basename}/files`,
        imageDir: `./${basename}/images`,
        rootIds: [],
        nodes: {}
    }, null, 2);
}

/** A new canvas from the canon (canvas-model createCanvas): id = title = the file name (the In-App link's canvasId — canvas D4). */
export function newCanvasFileText(title: string): string {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const CanvasModel = require('./canvas-model');
    return CanvasModel.serializeCanvas(CanvasModel.createCanvas({ id: title, title }));
}
