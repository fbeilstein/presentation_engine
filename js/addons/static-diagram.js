import { SlideAddons } from '../slides-addons.js?v=4';

SlideAddons.registerBlockPlugin('static-diagram', (config, body) => {
    try {
        const diagramConfig = JSON.parse(body.trim());

        // Build a lookup map of node IDs to their bounding boxes
        const nodeMap = {};
        if (diagramConfig.nodes) {
            diagramConfig.nodes.forEach(n => {
                const w = n.width || 120;
                const h = n.height || 40;
                const x = n.x || 0;
                const y = n.y || 0;
                nodeMap[n.id] = { x, y, w, h, cx: x + w / 2, cy: y + h / 2 };
            });
        }

        /**
         * Resolve a link endpoint. Accepts either:
         *  - A string node ID → returns the center of that node (with edge clipping)
         *  - An object {x, y} → returns it as-is
         */
        function resolveEndpoint(ref) {
            if (typeof ref === 'string') {
                const n = nodeMap[ref];
                if (!n) return { x: 0, y: 0 };
                return n;
            }
            return { x: ref.x || 0, y: ref.y || 0 };
        }

        /**
         * Given two node bounding boxes, compute the connection points on their edges.
         * The line goes from the border of 'src' to the border of 'dst'.
         */
        function edgePoints(srcRef, dstRef) {
            const src = typeof srcRef === 'string' ? nodeMap[srcRef] : null;
            const dst = typeof dstRef === 'string' ? nodeMap[dstRef] : null;

            const sx = src ? src.cx : (srcRef.x || 0);
            const sy = src ? src.cy : (srcRef.y || 0);
            const dx = dst ? dst.cx : (dstRef.x || 0);
            const dy = dst ? dst.cy : (dstRef.y || 0);

            // Clip to rect border for source
            let fromX = sx, fromY = sy;
            if (src) {
                const clip = clipToRect(sx, sy, dx, dy, src.w, src.h);
                fromX = clip.x; fromY = clip.y;
            }

            // Clip to rect border for destination
            let toX = dx, toY = dy;
            if (dst) {
                const clip = clipToRect(dx, dy, sx, sy, dst.w, dst.h);
                toX = clip.x; toY = clip.y;
            }

            return { fromX, fromY, toX, toY };
        }

        /**
         * Clip a line from (cx, cy) toward (tx, ty) to the border of a rectangle
         * centered at (cx, cy) with dimensions w × h.
         */
        function clipToRect(cx, cy, tx, ty, w, h) {
            const dx = tx - cx;
            const dy = ty - cy;
            if (dx === 0 && dy === 0) return { x: cx, y: cy };

            const hw = w / 2;
            const hh = h / 2;

            let t = 1;
            if (dx !== 0) t = Math.min(t, hw / Math.abs(dx));
            if (dy !== 0) t = Math.min(t, hh / Math.abs(dy));

            return { x: cx + dx * t, y: cy + dy * t };
        }

        /**
         * Render a label that may contain newlines as multiple <tspan> lines, vertically centered.
         */
        function renderMultilineText(label, cx, cy, fill, fontSize, fontWeight) {
            if (!label) return '';
            const lines = String(label).split(/\r?\n|\\n/);
            const fs = parseFloat(fontSize) || 14;
            const lineHeight = fs * 1.35;
            const totalH = lineHeight * lines.length;
            const startY = cy - totalH / 2 + fs * 0.85;

            let html = `<text x="${cx}" text-anchor="middle" fill="${fill}" font-size="${fs}px" font-weight="${fontWeight || '500'}">`;
            lines.forEach((line, i) => {
                html += `<tspan x="${cx}" y="${startY + i * lineHeight}">${line}</tspan>`;
            });
            html += `</text>\n`;
            return html;
        }

        // Auto-calculate viewBox dimensions if not explicitly set
        let minX = Infinity, minY = Infinity;
        let maxX = -Infinity, maxY = -Infinity;

        if (diagramConfig.nodes) {
            diagramConfig.nodes.forEach(n => {
                const x = n.x || 0;
                const y = n.y || 0;
                const w = n.width || 120;
                const h = n.height || 40;
                if (x < minX) minX = x;
                if (y < minY) minY = y;
                if (x + w > maxX) maxX = x + w;
                if (y + h > maxY) maxY = y + h;
            });
        }
        if (diagramConfig.groups) {
            diagramConfig.groups.forEach(g => {
                if (g.x < minX) minX = g.x;
                if (g.y < minY) minY = g.y;
                if (g.x + g.width > maxX) maxX = g.x + g.width;
                if (g.y + g.height + 30 > maxY) maxY = g.y + g.height + 30;
            });
        }

        let vbX = 0, vbY = 0, vbW = 800, vbH = 400;
        if (diagramConfig.width && diagramConfig.height) {
            vbX = 0;
            vbY = 0;
            vbW = diagramConfig.width;
            vbH = diagramConfig.height;
        } else if (minX !== Infinity) {
            const pad = 25;
            vbX = Math.max(0, minX - pad);
            vbY = Math.max(0, minY - pad);
            vbW = (maxX + pad) - vbX;
            vbH = (maxY + pad) - vbY;
        }

        const parseDim = (val) => (!val || val === true) ? '' : (!isNaN(val) ? val + '%' : val);
        const hasExplicitHeight = Boolean(config.kv.height && config.kv.height !== true);
        const svgHeight = hasExplicitHeight ? '100%' : 'auto';

        let svgHtml = `<svg viewBox="${vbX} ${vbY} ${vbW} ${vbH}" preserveAspectRatio="xMidYMid meet" style="width: 100%; height: ${svgHeight}; display: block; background: ${diagramConfig.background || 'transparent'}; font-family: 'Inter', system-ui, sans-serif;">\n`;

        // 1. Define Markers (Arrows) with unique ID
        const markerId = 'arrowhead-' + Math.random().toString(36).substring(2, 9);
        const linkColor = diagramConfig.linkColor || '#999';
        svgHtml += `<defs>
            <marker id="${markerId}" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto">
                <polygon points="0 0, 10 3.5, 0 7" fill="${linkColor}" />
            </marker>
        </defs>\n`;

        // 2. Render Groups (Containers)
        if (diagramConfig.groups) {
            diagramConfig.groups.forEach(g => {
                svgHtml += `<rect x="${g.x}" y="${g.y}" width="${g.width}" height="${g.height}" fill="${g.fill || 'rgba(0,0,0,0.05)'}" stroke="${g.stroke || '#ccc'}" stroke-dasharray="${g.dashed ? '5,5' : 'none'}" rx="10" />\n`;
                if (g.label) {
                    svgHtml += renderMultilineText(g.label, g.x + g.width / 2, g.y + g.height + 20, g.color || '#444', '13px', 'bold');
                }
            });
        }

        // 3. Render Links (Edges)
        if (diagramConfig.links) {
            diagramConfig.links.forEach(l => {
                let pathStr;

                if (Array.isArray(l.path)) {
                    // Explicit path with coordinate waypoints
                    pathStr = `M ${l.path[0].x} ${l.path[0].y} ` + l.path.slice(1).map(p => `L ${p.x} ${p.y}`).join(' ');
                } else if (typeof l.from === 'string' || typeof l.to === 'string') {
                    // String ID references → resolve to edge-clipped coordinates
                    const pts = edgePoints(l.from, l.to);
                    pathStr = `M ${pts.fromX} ${pts.fromY} L ${pts.toX} ${pts.toY}`;
                } else {
                    // Raw coordinate objects
                    pathStr = `M ${l.from.x} ${l.from.y} L ${l.to.x} ${l.to.y}`;
                }

                let extraAttr = '';
                if (l.dashed) extraAttr += 'stroke-dasharray="5,5" ';
                const showArrow = l.arrow !== false;
                if (showArrow) extraAttr += `marker-end="url(#${markerId})" `;

                svgHtml += `<path d="${pathStr}" stroke="${l.color || linkColor}" stroke-width="${l.width || 2}" fill="none" ${extraAttr}/>\n`;

                // Edge label
                if (l.label) {
                    let midX, midY;
                    if (Array.isArray(l.path) && l.path.length >= 2) {
                        midX = (l.path[0].x + l.path[1].x) / 2;
                        midY = (l.path[0].y + l.path[1].y) / 2;
                    } else {
                        const pts = edgePoints(l.from, l.to);
                        midX = (pts.fromX + pts.toX) / 2;
                        midY = (pts.fromY + pts.toY) / 2;
                    }
                    svgHtml += `<text x="${midX}" y="${midY - 8}" text-anchor="middle" fill="#666" font-size="12px">${l.label}</text>\n`;
                }
            });
        }

        // 4. Render Nodes (Entities)
        if (diagramConfig.nodes) {
            diagramConfig.nodes.forEach(n => {
                const w = n.width || 120;
                const h = n.height || 40;
                const x = n.x || 0;
                const y = n.y || 0;
                
                let fill = n.fill || "#fff";
                let textColor = n.color || "#333";
                let stroke = n.stroke || "#333";
                
                if (n.style) {
                    const fillMatch = n.style.match(/fill:\s*([^;]+)/);
                    const colorMatch = n.style.match(/color:\s*([^;]+)/);
                    const strokeMatch = n.style.match(/stroke:\s*([^;]+)/);
                    if (fillMatch) fill = fillMatch[1].trim();
                    if (colorMatch) textColor = colorMatch[1].trim();
                    if (strokeMatch) stroke = strokeMatch[1].trim();
                }
                
                svgHtml += `<g transform="translate(${x}, ${y})">\n`;
                
                if (n.type === 'cylinder') {
                    const rx = w / 2;
                    const ry = 10;
                    const d = `M 0 ${ry} A ${rx} ${ry} 0 0 1 ${w} ${ry} L ${w} ${h - ry} A ${rx} ${ry} 0 0 1 0 ${h - ry} Z`;
                    svgHtml += `<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="2" />\n`;
                    svgHtml += `<ellipse cx="${rx}" cy="${ry}" rx="${rx}" ry="${ry}" fill="${fill}" stroke="${stroke}" stroke-width="2" />\n`;
                } else {
                    const rx = n.type === 'pill' ? h / 2 : 4;
                    svgHtml += `<rect x="0" y="0" width="${w}" height="${h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="2" />\n`;
                }

                // Render label with multi-line support
                svgHtml += renderMultilineText(n.label, w / 2, h / 2, textColor, n.fontSize || '14px', '500');
                svgHtml += `</g>\n`;
            });
        }

        svgHtml += `</svg>`;

        let containerStyle = '';
        if (config.kv.left || config.kv.top || config.kv.absolute || config.kv.pos) {
            containerStyle += 'position: absolute; ';
            if (config.kv.left && config.kv.left !== true) containerStyle += `left: ${parseDim(config.kv.left)}; `;
            if (config.kv.top && config.kv.top !== true) containerStyle += `top: ${parseDim(config.kv.top)}; `;
            if (config.kv.width && config.kv.width !== true) containerStyle += `width: ${parseDim(config.kv.width)}; `;
            if (hasExplicitHeight) containerStyle += `height: ${parseDim(config.kv.height)}; `;
        } else {
            containerStyle += 'margin-top: 20px; ';
            if (config.kv.width && config.kv.width !== true) containerStyle += `width: ${parseDim(config.kv.width)}; `;
            if (hasExplicitHeight) containerStyle += `height: ${parseDim(config.kv.height)}; `;

            if (config.kv.center) {
                containerStyle += 'margin-left: auto; margin-right: auto; ';
            } else if (config.kv.right) {
                containerStyle += 'margin-left: auto; margin-right: 0; ';
            }
        }
        if (config.css) containerStyle += `${config.css}`;
        const classAttr = config.classes.length > 0 ? ` static-diagram-wrapper ${config.classes.join(' ')}` : ` static-diagram-wrapper`;

        return `<div class="${classAttr.trim()}" style="${containerStyle.trim()}">${svgHtml}</div>`;
    } catch (err) {
        console.error('Failed to parse static-diagram JSON:', err);
        return `<div style="color: #c62828;">Error rendering diagram.<br>${err.message}</div>`;
    }
});

