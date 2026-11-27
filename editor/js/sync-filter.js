import { EditorState, Annotation, Transaction } from '@codemirror/state';
import { regionMapField } from './region-map.js';

// Tag applied to sync-generated transactions so the filter ignores them
export const syncAnnotation = Annotation.define();

function findEditedRegion(regionMap, changes) {
    if (!regionMap || !regionMap.regions || regionMap.regions.length === 0) return null;

    let editedRegion = null;
    let editedFile = null;
    let spansMultipleRegionsSameFile = false;
    let crossesFiles = false;
    
    changes.iterChangedRanges((fromA, toA) => {
        // 1. Prefer a single region that completely contains [fromA, toA]
        const single = regionMap.regions.find(r => r.from <= fromA && r.to >= toA);
        if (single) {
            if (!editedRegion) {
                editedRegion = single;
                editedFile = single.file;
            } else if (editedRegion !== single) {
                if (single.file === editedFile) {
                    spansMultipleRegionsSameFile = true;
                } else {
                    crossesFiles = true;
                }
            }
            return;
        }

        // 2. Otherwise inspect all regions overlapped by [fromA, toA]
        const touched = regionMap.regions.filter(r => r.to > fromA && r.from < toA);
        if (touched.length === 0) {
            crossesFiles = true;
            return;
        }
        const files = new Set(touched.map(r => r.file));
        if (files.size > 1) {
            crossesFiles = true;
            return;
        }
        const onlyFile = touched[0].file;
        if (editedFile && editedFile !== onlyFile) {
            crossesFiles = true;
            return;
        }
        editedFile = onlyFile;
        spansMultipleRegionsSameFile = true;
    });
    
    if (crossesFiles) return 'crosses';
    if (spansMultipleRegionsSameFile) return 'same-file-multi';
    return editedRegion;
}

export const syncFilter = EditorState.transactionFilter.of((tr) => {
    // Guard: if this transaction was already produced by the sync filter, pass through
    if (tr.annotation(syncAnnotation)) return tr;
    if (tr.isUserEvent('undo') || tr.isUserEvent('redo')) return tr;
    if (!tr.docChanged) return tr;
    
    const regionMap = tr.startState.field(regionMapField);
    
    // 1. Identify which region(s) the edit touches
    const editedRegion = findEditedRegion(regionMap, tr.changes);
    if (!editedRegion || editedRegion === 'same-file-multi') return tr;
    
    // 2. Only block edits that cross between DIFFERENT files
    if (editedRegion === 'crosses') {
        return []; // Cancel the cross-file transaction
    }
    
    // 3. Find sibling instances of the same file
    const siblings = regionMap.fileInstances.get(editedRegion.file);
    if (!siblings || siblings.length <= 1) return tr; // No duplicates, pass through
    
    const matchingSiblings = siblings.filter(s => 
        s.localOffset === editedRegion.localOffset && 
        s.type === editedRegion.type &&
        s !== editedRegion
    );
    
    if (matchingSiblings.length === 0) return tr;
    
    // Compute the NEW content of this specific region
    let newContent = "";
    let cursor = editedRegion.from;
    const originalChanges = [];
    
    tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
        const insStr = inserted.toString();
        originalChanges.push({ from: fromA, to: toA, insert: insStr });
        if (fromA >= editedRegion.to || toA <= editedRegion.from) return; // Outside our region
        
        if (fromA > cursor) {
            newContent += tr.startState.doc.sliceString(cursor, fromA);
        }
        newContent += insStr;
        cursor = toA;
    });
    if (cursor < editedRegion.to) {
        newContent += tr.startState.doc.sliceString(cursor, editedRegion.to);
    }
    
    // Wholesale-replace each sibling region with the new content
    const siblingReplacements = matchingSiblings.map(sibling => ({
        from: sibling.from,
        to: sibling.to,
        insert: newContent
    }));
    
    // Return a single valid CM6 ChangeSpec array
    return {
        changes: [...originalChanges, ...siblingReplacements],
        annotations: syncAnnotation.of(true),
        userEvent: tr.annotation(Transaction.userEvent)
    };
});
