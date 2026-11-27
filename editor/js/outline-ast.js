import { StateField } from '@codemirror/state';
import { regionMapField } from './region-map.js';

function extractTitle(text) {
    const lines = text.split('\n');
    for (const line of lines) {
        if (line.trim().startsWith('#')) {
            return line.replace(/^#+\s*/, '').trim();
        }
    }
    return null;
}

export function buildOutline(state) {
    const regionMap = state.field(regionMapField, false);
    if (!regionMap || !regionMap.regions) return [];
    
    const doc = state.doc.toString();
    const slides = [];
    let globalIndex = 0;
    const localIndexCounters = {};

    // Restrict slide scanning strictly to the markdown payload (exclude html-preamble / html-postamble)
    const mdFrom = regionMap.markdownRange ? regionMap.markdownRange.from : 0;
    const mdTo = regionMap.markdownRange ? Math.min(regionMap.markdownRange.to, doc.length) : doc.length;
    
    function getRegionForOffset(offset) {
        let best = regionMap.regions[regionMap.regions.length - 1];
        for (const r of regionMap.regions) {
            if (offset >= r.from && offset < r.to) {
                if (r.type === 'include-directive') {
                    // The slide content actually starts in the included file.
                    // Advance offset to the start of the next region (the child file).
                    offset = r.to;
                    continue;
                }
                return r;
            }
        }
        return best;
    }

    function pushSlide(rawFrom, rawTo) {
        const text = doc.substring(rawFrom, rawTo);
        const nonWsIndex = text.search(/\S/);
        const targetOffset = nonWsIndex >= 0 ? rawFrom + nonWsIndex : rawFrom;
        const r = getRegionForOffset(targetOffset) || { file: 'unknown', fileStack: ['unknown'] };

        // Clamp slide bounds strictly inside its owning region so operations like
        // Extract-to-New-File never swallow leading !include(...) lines or trailing
        // parent-file newlines / html-postamble (</script></body></html>).
        let slideFrom = rawFrom;
        let slideTo = rawTo;
        if (r && r.from !== undefined && r.to !== undefined) {
            if (slideFrom < r.from && slideTo > r.from) {
                slideFrom = r.from;
            }
            if (slideTo > r.to && slideFrom <= r.to) {
                slideTo = r.to;
            }
        }

        if (localIndexCounters[r.file] === undefined) localIndexCounters[r.file] = 0;

        const cleanText = doc.substring(slideFrom, slideTo);
        slides.push({
            globalIndex: globalIndex++,
            from: slideFrom,
            to: slideTo,
            file: r.file,
            fileStack: r.fileStack || [r.file],
            localIndex: localIndexCounters[r.file]++,
            title: extractTitle(cleanText) || `Slide ${globalIndex}`
        });
    }
    
    const mdSlice = doc.substring(mdFrom, mdTo);
    const lines = mdSlice.split('\n');
    let currentSlideFrom = mdFrom;
    let currentOffset = mdFrom;
    
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.trim() === '---') {
            if (currentOffset >= currentSlideFrom) {
                pushSlide(currentSlideFrom, currentOffset);
            }
            currentSlideFrom = currentOffset + line.length + (i < lines.length - 1 ? 1 : 0);
        }
        currentOffset += line.length + (i < lines.length - 1 ? 1 : 0);
    }
    
    if (currentOffset >= currentSlideFrom) {
        pushSlide(currentSlideFrom, currentOffset);
    }
    
    // Do NOT filter out any slides, because bridge.js does not filter them out when splitting by ---
    // If there is an empty slide, it will exist in both outline and bridge.js
    return slides;
}

export const outlineField = StateField.define({
    create(state) { return buildOutline(state); },
    update(outline, tr) {
        if (!tr.docChanged && tr.state.field(regionMapField, false) === tr.startState.field(regionMapField, false)) {
            return outline;
        }
        return buildOutline(tr.state);
    }
});
