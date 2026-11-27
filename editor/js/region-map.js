import { StateEffect, StateField, Annotation } from "@codemirror/state";

export const setRegionMap = StateEffect.define();

export const expandRegionAnnotation = Annotation.define();

export function emptyRegionMap() {
    return {
        regions: [],
        fileInstances: new Map(),
        fileContents: new Map(),
        includeTree: null,
        markdownRange: null,
        rootFile: null
    };
}

export const regionMapField = StateField.define({
    create() {
        return emptyRegionMap();
    },
    update(map, tr) {
        for (let e of tr.effects) {
            if (e.is(setRegionMap)) return e.value;
        }
        if (!tr.docChanged) return map;
        return remapRegions(map, tr);
    }
});

export function remapRegions(map, tr) {
    const expandFile = tr.annotation(expandRegionAnnotation);
    const regions = map.regions;

    // Partition invariant: every interior boundary between regions[i] and regions[i+1]
    // MUST use the SAME mapPos association on both sides so edits NEVER create unowned
    // dead gaps (fromAssoc=+1, toAssoc=-1 on both sides) or overlapping regions.
    const boundaryAssoc = new Array(regions.length + 1);
    boundaryAssoc[0] = -1; // start of document stays at 0
    boundaryAssoc[regions.length] = 1; // end of document expands with EOF inserts

    for (let i = 0; i < regions.length - 1; i++) {
        const left = regions[i];
        const right = regions[i + 1];
        if (expandFile) {
            if (left.file === expandFile && right.file !== expandFile) {
                boundaryAssoc[i + 1] = 1; // left (expanded file) owns boundary
            } else if (right.file === expandFile && left.file !== expandFile) {
                boundaryAssoc[i + 1] = -1; // right (expanded file) owns boundary
            } else {
                boundaryAssoc[i + 1] = 1; // same file: left absorbs boundary inserts
            }
        } else if (right.type === 'expanded-include' && left.type !== 'expanded-include') {
            boundaryAssoc[i + 1] = -1; // start of expanded child owns boundary
        } else if (left.type === 'expanded-include' && right.type !== 'expanded-include') {
            boundaryAssoc[i + 1] = 1; // end of expanded child owns boundary
        } else if (left.type === 'html-preamble') {
            boundaryAssoc[i + 1] = -1; // markdown-content after <script> owns boundary
        } else {
            // markdown-content | include-directive, markdown-content | html-postamble, etc.
            boundaryAssoc[i + 1] = 1; // left region absorbs insertions cleanly
        }
    }

    const newRegions = regions.map((r, idx) => {
        const fromAssoc = boundaryAssoc[idx];
        const toAssoc = boundaryAssoc[idx + 1];
        const expandFrom = fromAssoc === -1;
        const expandTo = toAssoc === 1;

        let newFrom = tr.changes.mapPos(r.from, fromAssoc);
        let newTo = tr.changes.mapPos(r.to, toAssoc);

        // When an insertion coincides with a deletion right at an expanding boundary,
        // ensure the expanding region absorbs the replacement cleanly without inverting.
        tr.changes.iterChanges((fromA, toA, fromB, toB) => {
            if (expandFrom && r.from === toA && r.to >= toA) {
                newFrom = Math.min(newFrom, fromB);
            }
            if (expandTo && r.to === fromA && r.from <= fromA) {
                newTo = Math.max(newTo, toB);
            }
            // If an explicit expandFile replaces this entire region [r.from, r.to], keep it covering [fromB, toB]
            if (expandFile && r.file === expandFile && fromA <= r.from && toA >= r.to && r.from < r.to) {
                newFrom = Math.min(newFrom, fromB);
                newTo = Math.max(newTo, toB);
            }
        });

        if (newTo < newFrom) {
            newTo = newFrom;
        }

        return {
            ...r,
            from: newFrom,
            to: newTo
        };
    });

    // Remap markdownRange cleanly too so outline-ast stays accurate between rebuilds
    let newMarkdownRange = map.markdownRange;
    if (map.markdownRange) {
        const preambleIdx = regions.findIndex(r => r.type === 'html-preamble');
        const postambleIdx = regions.findIndex(r => r.type === 'html-postamble');
        const mf = preambleIdx !== -1 ? newRegions[preambleIdx].to : 0;
        const mt = postambleIdx !== -1 ? newRegions[postambleIdx].from : tr.state.doc.length;
        newMarkdownRange = { from: mf, to: Math.max(mf, mt) };
    }
    
    const newFileInstances = new Map();
    for (const [file, instances] of map.fileInstances.entries()) {
        const mappedInstances = [];
        for (const inst of instances) {
            const index = map.regions.indexOf(inst);
            if (index !== -1) {
                mappedInstances.push(newRegions[index]);
            }
        }
        newFileInstances.set(file, mappedInstances);
    }
    
    return {
        ...map,
        regions: newRegions,
        markdownRange: newMarkdownRange,
        fileInstances: newFileInstances
    };
}

export function resolveIncludePath(basePath, relativePath) {
    basePath = basePath.replace(/\\/g, '/');
    relativePath = relativePath.replace(/\\/g, '/');
    if (relativePath.startsWith('/')) return relativePath.substring(1);
    const baseParts = basePath.split('/');
    baseParts.pop();
    const relParts = relativePath.split('/');
    for (const part of relParts) {
        if (part === '.') continue;
        if (part === '..') {
            if (baseParts.length > 0) baseParts.pop();
        } else {
            baseParts.push(part);
        }
    }
    return baseParts.join('/');
}

// Builds both the flat text and the region map in a single pass
export function buildFlatTextAndRegionMap(fileCache, rootFile) {
    let currentOffset = 0;
    let flatText = "";
    const map = emptyRegionMap();
    map.rootFile = rootFile;
    
    let rootContent = fileCache[rootFile] || "";
    let markdownContent = rootContent;
    let preamble = "";
    let postamble = "";
    let isHtml = rootFile.endsWith('.html');
    
    if (isHtml) {
        const match = rootContent.match(/([\s\S]*?<script type="text\/markdown"[^>]*>)([\s\S]*?)(<\/script>[\s\S]*)/);
        if (match) {
            preamble = match[1];
            markdownContent = match[2];
            postamble = match[3];
            
            flatText += preamble;
            map.regions.push({
                from: 0,
                to: preamble.length,
                file: rootFile,
                type: 'html-preamble',
                depth: 0,
                localOffset: -1
            });
            currentOffset += preamble.length;
            map.markdownRange = { from: currentOffset, to: currentOffset + markdownContent.length };
        } else {
            isHtml = false;
            map.markdownRange = { from: 0, to: rootContent.length };
        }
    } else {
        map.markdownRange = { from: 0, to: rootContent.length };
    }
    
    const instanceCounters = new Map();
    
    function appendTree(path, content, depth, parentStack = []) {
        map.fileContents.set(path, content);
        const node = { file: path, children: [] };
        
        const currentStack = [...parentStack, path];
        
        let cCount = instanceCounters.get(path) || 0;
        const instanceIndex = cCount;
        instanceCounters.set(path, cCount + 1);
        
        const lines = content.split('\n');
        
        let currentRegionStart = currentOffset;
        let currentLocalOffset = 0;
        let currentRegionLocalStart = 0;
        
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const match = line.match(/^\s*!include\((.+)\)\s*$/);
            
            if (match) {
                const childPath = resolveIncludePath(path, match[1]);
                const childContent = fileCache[childPath];
                if (childContent !== undefined && childContent !== null && !currentStack.includes(childPath)) {
                    // Close the markdown-content region before the include
                    map.regions.push({
                        from: currentRegionStart,
                        to: currentOffset,
                        file: path,
                        fileStack: currentStack,
                        type: depth === 0 ? 'markdown-content' : 'expanded-include',
                        depth: depth,
                        instanceIndex: instanceIndex,
                        localOffset: currentRegionLocalStart
                    });
                
                    const lineText = line + (i < lines.length - 1 ? '\n' : '');
                    flatText += lineText;
                    
                    map.regions.push({
                        from: currentOffset,
                        to: currentOffset + lineText.length,
                        file: path,
                        fileStack: currentStack,
                        type: 'include-directive',
                        depth: depth,
                        instanceIndex: instanceIndex,
                        localOffset: currentLocalOffset
                    });
                    
                    currentOffset += lineText.length;
                    currentLocalOffset += lineText.length;
                    currentRegionStart = currentOffset; // Next markdown region starts here
                    currentRegionLocalStart = currentLocalOffset;

                    const childNode = appendTree(childPath, childContent, depth + 1, currentStack);
                    node.children.push(childNode);
                    
                    if (flatText.length > 0 && !flatText.endsWith('\n')) {
                        flatText += '\n';
                        currentOffset += 1;
                        currentLocalOffset += 1;
                    }
                    
                    currentRegionStart = currentOffset; // Any content after the include starts here
                    currentRegionLocalStart = currentLocalOffset;
                } else {
                    // If the file does not exist, treat the !include as plain text so the user can fix the typo
                    const lineText = line + (i < lines.length - 1 ? '\n' : '');
                    flatText += lineText;
                    currentOffset += lineText.length;
                    currentLocalOffset += lineText.length;
                }
            } else {
                const lineText = line + (i < lines.length - 1 ? '\n' : '');
                flatText += lineText;
                currentOffset += lineText.length;
                currentLocalOffset += lineText.length;
            }
        }
        
        // Close the last markdown region
            map.regions.push({
                from: currentRegionStart,
                to: currentOffset,
                file: path,
                fileStack: currentStack,
                type: depth === 0 ? 'markdown-content' : 'expanded-include',
                depth: depth,
                instanceIndex: instanceIndex,
                localOffset: currentRegionLocalStart
            });
        
        return node;
    }
    
    map.includeTree = appendTree(rootFile, markdownContent, 0);
    
    if (isHtml) {
        flatText += postamble;
        map.markdownRange.to = currentOffset;
        map.regions.push({
            from: currentOffset,
            to: currentOffset + postamble.length,
            file: rootFile,
            type: 'html-postamble',
            depth: 0,
            localOffset: Infinity
        });
        currentOffset += postamble.length;
    }
    
    for (const r of map.regions) {
        if (!map.fileInstances.has(r.file)) {
            map.fileInstances.set(r.file, []);
        }
        map.fileInstances.get(r.file).push(r);
    }
    
    return { flatText, map };
}
