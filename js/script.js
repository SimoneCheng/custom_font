(() => {
    "use strict";

    const config = window.FONT_DATA_CONFIG;
    const gallery = document.getElementById("gallery");
    const statusText = document.getElementById("statusText");
    const statusDetail = document.getElementById("statusDetail");
    const categorySelect = document.getElementById("categorySelect");
    const selectionCount = document.getElementById("selectionCount");
    
    let currentAnimations = [];
    let pairedByCategory = new Map();
    let roughGlyphsByLabel = new Map();
    let neatGlyphsByLabel = new Map();
    let isLoading = false;
    
    let currentPage = 1;
    const PAGE_SIZE = 100;
    
    const svgTextCache = new Map();
    
    // 建立分頁區域，放在字體展示區下方
    const paginationNav = document.createElement("nav");
    paginationNav.className = "pagination";
    paginationNav.setAttribute("aria-label", "字體分頁");
    gallery.insertAdjacentElement("afterend", paginationNav);

    function setStatus(message, detail = "") {
        statusText.textContent = message;
        statusDetail.textContent = detail;
    }

    function getRepositoryInfo() {
        let owner = config.owner;
        let repo = config.repo;
        if ((!owner || !repo) && location.hostname.endsWith(".github.io")) {
            owner ||= location.hostname.replace(/\.github\.io$/i, "");
            const firstPath = location.pathname.split("/").filter(Boolean)[0];
            repo ||= firstPath || `${owner}.github.io`;
        }
        if (!owner || !repo) {
            throw new Error("無法自動判斷 GitHub Repository。請確認網站已部署到 GitHub Pages；若在本機預覽，請在 config.js 填入 owner 與 repo。");
        }
        return { owner, repo };
    }

    function shuffle(items) {
        const result = [...items];
        for (let i = result.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [result[i], result[j]] = [result[j], result[i]];
        }
        return result;
    }

    function githubRawUrl(path) {
        const { owner, repo } = getRepositoryInfo();
        const encodedPath = path.split("/").map(encodeURIComponent).join("/");
        return `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(config.branch)}/${encodedPath}`;
    }


    async function getRepositoryFiles() {
        const { owner, repo } = getRepositoryInfo();
        const branch = config.branch || "main";
    
        const apiUrl =
            `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
    
        console.log("開始搜尋 GitHub Repository：", apiUrl);
    
        try {
            // 最多等待 15 秒，避免畫面一直卡住
            const response = await fetch(apiUrl, {
                headers: {
                    "Accept": "application/vnd.github+json"
                },
                cache: "no-store",
                signal: AbortSignal.timeout(15000)
            });
    
            console.log("GitHub API HTTP 狀態：", response.status);
    
            if (!response.ok) {
                if (response.status === 404) {
                    throw new Error(
                        `找不到 Repository 或 branch：${owner}/${repo}/${branch}`
                    );
                }
    
                if (response.status === 403) {
                    throw new Error(
                        "GitHub API 請求受限（403），可能已達未登入 API 使用限制。"
                    );
                }
    
                throw new Error(`GitHub API 回應錯誤：HTTP ${response.status}`);
            }
    
            const data = await response.json();
    
            if (data.truncated) {
                throw new Error("GitHub 回傳的檔案清單不完整。");
            }
    
            const allFiles = (data.tree || [])
                .filter(item => item.type === "blob")
                .map(item => item.path);
            
            const paths = allFiles.filter(path =>
                path.toLowerCase().endsWith(".svg")
            );
            
            const fontFolder = (config.fontPath || "fonts").replace(/\/+$/, "");
            
            const fontPaths = allFiles.filter(path =>
                path.startsWith(fontFolder + "/") &&
                /\.(ttf|otf|woff2?)$/i.test(path)
            );
    
            console.log("GitHub 找到 SVG 數量：", paths.length);
            console.log("SVG 範例：", paths.slice(0, 10));
    
            if (paths.length === 0) {
                throw new Error(
                    "Repository 中找不到 SVG，請確認 font_dataset 資料夾位置。"
                );
            }
    
            return { paths, fontPaths };
    
        } catch (error) {
            if (error.name === "TimeoutError" || error.name === "AbortError") {
                throw new Error(
                    "連線 GitHub API 超過 15 秒仍未收到回應，請檢查網路或 GitHub API 是否可連線。"
                );
            }
    
            throw error;
        }
    }


    function buildPairs(paths) {
        const rootParts = config.datasetPath.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
        const byCategory = new Map();
        for (const path of paths) {
            const parts = path.split("/");
            if (parts.length !== rootParts.length + 3) continue;
            if (!rootParts.every((part, index) => parts[index] === part)) continue;
            const [category, style, filename] = parts.slice(rootParts.length);
            if (style !== config.neatFolder && style !== config.roughFolder) continue;
            if (!byCategory.has(category)) byCategory.set(category, { neat: new Map(), rough: new Map() });
            const files = byCategory.get(category);
            (style === config.neatFolder ? files.neat : files.rough).set(filename, path);
        }

        const result = new Map();
        roughGlyphsByLabel = new Map();
        neatGlyphsByLabel = new Map();
        for (const [category, files] of byCategory) {
            const pairs = [];

            // 展示原始句子只需要潦草 SVG，因此即使沒有對應工整字，也先收錄潦草字。
            for (const [filename, roughPath] of files.rough) {
                const label = filename.replace(/\.svg$/i, "");
                if (!roughGlyphsByLabel.has(label)) roughGlyphsByLabel.set(label, []);
                roughGlyphsByLabel.get(label).push({ category, path: roughPath });
            }

            for (const [filename, neatPath] of files.neat) {
            
                const label = filename.replace(/\.svg$/i, "");
                neatGlyphsByLabel.set(`${category}/${label}`, neatPath);
                const roughPath = files.rough.get(filename);
            
                if (!roughPath) continue;
            
                pairs.push({
                    label: label,
                    category: category,
                    source: neatPath,
                    target: roughPath
                });
            }
            if (pairs.length) result.set(category, pairs);
        }
        return result;
    }

    function populateCategorySelect() {
        const categories = [...pairedByCategory.keys()].sort((a, b) => a.localeCompare(b, "zh-Hant"));
        categorySelect.replaceChildren();
        if (!categories.length) {
            categorySelect.add(new Option("找不到有效的字體種類", ""));
            categorySelect.disabled = true;
            throw new Error("在 font_dataset 中找不到有效的工整／潦草 SVG 配對。請確認資料夾架構及檔名相同。");
        }
        for (const category of categories) {
            const count = pairedByCategory.get(category).length;
            categorySelect.add(new Option(`${category}（${count} 組配對）`, category));
        }
        categorySelect.disabled = false;
        selectionCount.textContent = `每頁顯示 100 個字，每行 8 個字`;
    }

    async function getSvgText(path) {
        if (!svgTextCache.has(path)) {
            const request = fetch(githubRawUrl(path), { cache: "force-cache" }).then(response => {
                if (!response.ok) throw new Error(`無法讀取 SVG：${path}（HTTP ${response.status}）`);
                return response.text();
            });
            svgTextCache.set(path, request);
        }
        return svgTextCache.get(path);
    }

    async function loadSvg(path) {
        const text = await getSvgText(path);
        const doc = new DOMParser().parseFromString(text, "image/svg+xml");
        if (doc.querySelector("parsererror") || doc.documentElement.tagName.toLowerCase() !== "svg") {
            throw new Error(`SVG 格式錯誤：${path}`);
        }
        return document.importNode(doc.documentElement, true);
    }

    const SVG_NS = "http://www.w3.org/2000/svg";
    const NORMALIZED_SIZE = 300;
    const NORMALIZED_PADDING = 30;

    function readViewBox(svg) {
        const values = (svg.getAttribute("viewBox") || "").trim().split(/[ ,]+/).map(Number);
        if (values.length === 4 && values.every(Number.isFinite) && values[2] > 0 && values[3] > 0) {
            return values;
        }
        const width = parseFloat(svg.getAttribute("width")) || 300;
        const height = parseFloat(svg.getAttribute("height")) || 300;
        return [0, 0, width, height];
    }

    function mountForMeasurement(svg) {
        const [, , vbWidth, vbHeight] = readViewBox(svg);
        svg.setAttribute("width", String(Math.max(300, vbWidth)));
        svg.setAttribute("height", String(Math.max(300, vbHeight)));
        svg.style.position = "fixed";
        svg.style.left = "-10000px";
        svg.style.top = "0";
        svg.style.width = `${Math.max(300, vbWidth)}px`;
        svg.style.height = `${Math.max(300, vbHeight)}px`;
        svg.style.visibility = "hidden";
        svg.style.pointerEvents = "none";
        document.body.append(svg);
    }

    function unmountAfterMeasurement(svg) {
        svg.remove();
        svg.style.removeProperty("position");
        svg.style.removeProperty("left");
        svg.style.removeProperty("top");
        svg.style.removeProperty("width");
        svg.style.removeProperty("height");
        svg.style.removeProperty("visibility");
        svg.style.removeProperty("pointer-events");
    }

    function normalizeSvgForDisplay(svg) {
        mountForMeasurement(svg);
        try {
            const box = svg.getBBox();
            if (box && box.width > 0 && box.height > 0) {
                const padX = Math.max(box.width * 0.06, 2);
                const padY = Math.max(box.height * 0.06, 2);
                svg.setAttribute("viewBox", [
                    box.x - padX, box.y - padY,
                    box.width + padX * 2, box.height + padY * 2
                ].join(" "));
            }
            svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
            svg.removeAttribute("width");
            svg.removeAttribute("height");
            svg.classList.add("phrase-glyph");
            return svg;
        } finally {
            unmountAfterMeasurement(svg);
        }
    }


    // 字型選單：讀取 config.fonts 列出的本機字型檔（與網頁放在一起），
    // 每個字型以自己的名稱註冊，避免不同檔案搶用同一個 font-family 名稱。
    // 只有被選到的字型才會下載。
    const fontFaces = new Map();   // name -> Promise<FontFace>
    let fontReady = Promise.resolve();

    function loadFont(entry) {
        if (!fontFaces.has(entry.name)) {
            const url = new URL(entry.file, document.baseURI).href;
            const face = new FontFace(entry.name, `url("${url}")`);
            const promise = face.load().then(loaded => {
                document.fonts.add(loaded);
                return loaded;
            });
            promise.catch(() => fontFaces.delete(entry.name));   // 失敗可重試
            fontFaces.set(entry.name, promise);
        }
        return fontFaces.get(entry.name);
    }

    async function selectFont(entry) {
        const select = document.getElementById("fontSelect");
        fontReady = loadFont(entry);
        try {
            await fontReady;
            applySelectedFont(entry.name);
            if (select) select.title = "";
        } catch (error) {
            console.error(`字型載入失敗：${entry.name}（${entry.file}）`, error);
            if (select) select.title = `${entry.name} 載入失敗，請確認 ${entry.file} 是否存在`;
            setStatus(`字型 ${entry.name} 載入失敗`, `請確認 ${entry.file} 是否存在。`);
        }
    }

    function initFontSelector() {
        const select = document.getElementById("fontSelect");
        const fonts = (config.fonts || []).filter(entry => entry && entry.name && entry.file);
        if (!select) return;

        select.replaceChildren();
        if (!fonts.length) {
            select.add(new Option("找不到字型（請在 config.js 設定 fonts）", ""));
            select.disabled = true;
            return;
        }
        for (const entry of fonts) select.add(new Option(entry.name, entry.name));

        const byName = new Map(fonts.map(entry => [entry.name, entry]));
        const initial = byName.get(config.defaultFont) || fonts[0];
        select.value = initial.name;
        select.addEventListener("change", () => {
            const entry = byName.get(select.value);
            if (entry) selectFont(entry);
        });
        return selectFont(initial);
    }

    // 套用選擇的字型：透過 CSS 變數 --display-font 影響上方展示文字與長恨歌
    function applySelectedFont(fontName) {
        document.documentElement.style.setProperty("--display-font", `"${fontName}"`);
        console.log(`目前使用字型：${fontName}`);
    }

    function convertBasicShapeToPath(element) {
        const tag = element.tagName.toLowerCase();
        const n = name => parseFloat(element.getAttribute(name)) || 0;
        let d = "";
        if (tag === "line") {
            d = `M ${n("x1")} ${n("y1")} L ${n("x2")} ${n("y2")}`;
        } else if (tag === "polyline" || tag === "polygon") {
            const points = (element.getAttribute("points") || "").trim().split(/[ ,]+/).map(Number);
            if (points.length < 4 || points.length % 2) return null;
            d = points.reduce((acc, value, index) => acc + (index % 2 === 0 ? `${index === 0 ? "M" : " L"} ${value}` : ` ${value}`), "");
            if (tag === "polygon") d += " Z";
        } else if (tag === "rect") {
            const x=n("x"), y=n("y"), w=n("width"), h=n("height");
            if (!(w > 0 && h > 0)) return null;
            let rx=Math.max(0, n("rx")), ry=Math.max(0, n("ry"));
            if (!rx && ry) rx=ry;
            if (!ry && rx) ry=rx;
            rx=Math.min(rx,w/2); ry=Math.min(ry,h/2);
            d = rx && ry
                ? `M ${x+rx} ${y} H ${x+w-rx} A ${rx} ${ry} 0 0 1 ${x+w} ${y+ry} V ${y+h-ry} A ${rx} ${ry} 0 0 1 ${x+w-rx} ${y+h} H ${x+rx} A ${rx} ${ry} 0 0 1 ${x} ${y+h-ry} V ${y+ry} A ${rx} ${ry} 0 0 1 ${x+rx} ${y} Z`
                : `M ${x} ${y} H ${x+w} V ${y+h} H ${x} Z`;
        } else if (tag === "circle" || tag === "ellipse") {
            const cx=n("cx"), cy=n("cy");
            const rx=tag === "circle" ? n("r") : n("rx");
            const ry=tag === "circle" ? rx : n("ry");
            if (!(rx > 0 && ry > 0)) return null;
            d = `M ${cx-rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx+rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx-rx} ${cy} Z`;
        } else {
            return null;
        }
        const path = document.createElementNS(SVG_NS, "path");
        for (const attr of [...element.attributes]) {
            if (!["x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "width", "height", "points"].includes(attr.name)) {
                path.setAttribute(attr.name, attr.value);
            }
        }
        path.setAttribute("d", d);
        element.replaceWith(path);
        return path;
    }

    function getMorphablePaths(svg) {
        const unsupported = [...svg.querySelectorAll("text, use, image, foreignObject")];
        if (unsupported.length) {
            throw new Error("SVG 含有文字、use、image 或 foreignObject 元素；請先將這些元素轉成路徑（Path）再使用變形動畫。");
        }
        const shapes = [...svg.querySelectorAll("line, polyline, polygon, rect, circle, ellipse")]
            .filter(shape => !shape.closest("defs, clipPath, mask, marker, pattern, symbol"));
        for (const shape of shapes) {
            if (!convertBasicShapeToPath(shape)) {
                throw new Error(`無法轉換 SVG 元素：${shape.tagName}`);
            }
        }
        return [...svg.querySelectorAll("path")]
            .filter(path => !path.closest("defs, clipPath, mask, marker, pattern, symbol"));
    }

    const STYLE_PROPERTIES = [
        "fill", "fill-rule", "fill-opacity", "stroke", "stroke-width", "stroke-linecap",
        "stroke-linejoin", "stroke-miterlimit", "stroke-dasharray", "stroke-dashoffset",
        "stroke-opacity", "opacity", "clip-rule", "vector-effect", "paint-order"
    ];

    // keepOriginalSize：不放大、不置中，保留字在 0~300 稿紙中的原始大小與位置（上方展示句子使用）
    function normalizeSvgForMorph(svg, enlarge = 1, keepOriginalSize = false) {
        mountForMeasurement(svg);
        try {
            const paths = getMorphablePaths(svg);
            if (!paths.length) throw new Error("SVG 中找不到可變形的圖形路徑。");
            const rootScreenMatrix = svg.getScreenCTM();
            if (!rootScreenMatrix) throw new Error("瀏覽器無法計算 SVG 座標，請確認 SVG 有有效的 viewBox。");
            const rootInverse = rootScreenMatrix.inverse();
            const pathRecords = paths.map(path => {
                const length = path.getTotalLength();
                if (!Number.isFinite(length) || length <= 0) return null;
                const pathMatrix = rootInverse.multiply(path.getScreenCTM());
                const sampleCount = Math.max(48, Math.min(420, Math.ceil(length / 2.5)));
                const points = [];
                // 同一筆上相鄰取樣點的距離一定 ≤ step；明顯大於 step 代表跨到新筆畫（M）。
                // 要在縮放前判斷，否則小字（聲調、標點）放大後會被誤判成每個點都是新筆畫而消失。
                const step = length / sampleCount;
                let previousRaw = null;
                for (let i = 0; i <= sampleCount; i++) {
                    const point = path.getPointAtLength(length * i / sampleCount);
                    const mapped = new DOMPoint(point.x, point.y).matrixTransform(pathMatrix);
                    const breakBefore = !previousRaw || Math.hypot(point.x - previousRaw.x, point.y - previousRaw.y) > step * 2;
                    points.push({ x: mapped.x, y: mapped.y, breakBefore });
                    previousRaw = point;
                }
                const computed = getComputedStyle(path);
                const styles = {};
                for (const property of STYLE_PROPERTIES) {
                    const value = computed.getPropertyValue(property);
                    if (value) styles[property] = value;
                }
                return { path, points, styles, closed: /[zZ]\s*$/.test(path.getAttribute("d") || "") };
            }).filter(Boolean);

            if (!pathRecords.length) throw new Error("SVG 路徑沒有可計算的筆畫長度。");

            const allPoints = pathRecords.flatMap(record => record.points);
            
            const minX = Math.min(...allPoints.map(point => point.x));
            const maxX = Math.max(...allPoints.map(point => point.x));
            const minY = Math.min(...allPoints.map(point => point.y));
            const maxY = Math.max(...allPoints.map(point => point.y));
            
            const boxWidth = Math.max(maxX - minX, 0.001);
            const boxHeight = Math.max(maxY - minY, 0.001);
            
            const availableSize = NORMALIZED_SIZE - NORMALIZED_PADDING * 2;
            
            const scale = availableSize / Math.max(boxWidth, boxHeight);
            
            const finalScale = keepOriginalSize ? 1 : scale * enlarge;

            function getMedian(values) {
                const sorted = [...values].sort((a, b) => a - b);
                const middle = Math.floor(sorted.length / 2);
            
                return sorted.length % 2 === 0
                    ? (sorted[middle - 1] + sorted[middle]) / 2
                    : sorted[middle];
            }
            
            const centerX = getMedian(allPoints.map(point => point.x));
            const centerY = getMedian(allPoints.map(point => point.y));
            
            const offsetX = keepOriginalSize ? 0 : NORMALIZED_SIZE / 2 - centerX * finalScale;
            const offsetY = keepOriginalSize ? 0 : NORMALIZED_SIZE / 2 - centerY * finalScale;

            const normalizedSvg = document.createElementNS(SVG_NS, "svg");
            normalizedSvg.setAttribute("viewBox", `0 0 ${NORMALIZED_SIZE} ${NORMALIZED_SIZE}`);
            normalizedSvg.setAttribute("preserveAspectRatio", "xMidYMid meet");
            normalizedSvg.setAttribute("xmlns", SVG_NS);
            normalizedSvg.classList.add("glyph-svg");

            function scaleStrokeMetric(value) {
                if (!value || value === "none" || value.includes("%")) return value;
                return value.replace(/-?\d*\.?\d+(?:e[-+]?\d+)?/ig, number => String(Number(number) * finalScale));
            }

            for (const record of pathRecords) {
                const points = record.points.map(point => ({
                    x: point.x * finalScale + offsetX,
                    y: point.y * finalScale + offsetY,
                    breakBefore: point.breakBefore
                }));
                const commands = [];
                for (const point of points) {
                    commands.push(`${point.breakBefore ? "M" : "L"} ${point.x.toFixed(3)} ${point.y.toFixed(3)}`);
                }
                if (record.closed && points.length > 2) commands.push("Z");
                const normalizedPath = document.createElementNS(SVG_NS, "path");
                normalizedPath.setAttribute("d", commands.join(" "));
                for (const [property, value] of Object.entries(record.styles)) {
                    const adjusted = ["stroke-width", "stroke-dasharray", "stroke-dashoffset"].includes(property)
                        ? scaleStrokeMetric(value)
                        : value;
                    normalizedPath.setAttribute(property, adjusted);
                }
                normalizedSvg.append(normalizedPath);
            }
            return normalizedSvg;
        } finally {
            unmountAfterMeasurement(svg);
        }
    }


    // 上方「去南湖會經過／三國一帶」：資料集中有工整＋潦草 SVG 的字做變形動畫，
    // 沒有的字才用目前選擇的字型顯示文字。
    let showcaseAnimations = [];
    let showcaseCategory = null;

    // 優先使用目前選擇的種類；該種類沒有這個字時，改找其他種類。
    function findShowcaseGlyph(char, preferredCategory) {
        const roughEntries = [...(roughGlyphsByLabel.get(char) || [])]
            .sort((a, b) => (b.category === preferredCategory) - (a.category === preferredCategory));
        for (const rough of roughEntries) {
            const neatPath = neatGlyphsByLabel.get(`${rough.category}/${char}`);
            if (neatPath) return { neatPath, roughPath: rough.path, category: rough.category };
        }
        return null;
    }

    async function buildShowcaseGlyph(char, preferredCategory) {
        const found = findShowcaseGlyph(char, preferredCategory);
        if (!found) return null;
        try {
            const [rawNeatSvg, rawRoughSvg] = await Promise.all([loadSvg(found.neatPath), loadSvg(found.roughPath)]);
            // normalizeSvgForMorph 回傳的就是 SVG 元素，直接使用（不需要再用 DOMParser 解析）
            const neatSvg = normalizeSvgForMorph(rawNeatSvg, 1, true);
            const roughSvg = normalizeSvgForMorph(rawRoughSvg, 1, true);
            const sourcePaths = [...neatSvg.querySelectorAll("path")];
            const targetPaths = [...roughSvg.querySelectorAll("path")];
            if (!sourcePaths.length || sourcePaths.length !== targetPaths.length) {
                console.warn(`展示字「${char}」工整與潦草筆畫數量不一致（${sourcePaths.length} / ${targetPaths.length}），改用字型顯示。`);
                return null;
            }
            neatSvg.classList.remove("glyph-svg");
            neatSvg.classList.add("phrase-glyph");
            neatSvg.setAttribute("role", "img");
            neatSvg.setAttribute("aria-label", char);
            return { svg: neatSvg, sourcePaths, targetPaths };
        } catch (error) {
            console.error(`展示字「${char}」載入失敗，改用字型顯示。`, error);
            return null;
        }
    }

    function sharedShowcaseViewBox(glyphList) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const glyph of glyphList) {
            for (const path of glyph.sourcePaths) {
                const numbers = (path.getAttribute("d") || "").match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) || [];
                for (let i = 0; i + 1 < numbers.length; i += 2) {
                    const x = Number(numbers[i]), y = Number(numbers[i + 1]);
                    if (x < minX) minX = x; if (x > maxX) maxX = x;
                    if (y < minY) minY = y; if (y > maxY) maxY = y;
                }
            }
        }
        if (!Number.isFinite(minX)) return null;
        const size = Math.max(maxX - minX, maxY - minY) * 1.08;
        const centerX = (minX + maxX) / 2, centerY = (minY + maxY) / 2;
        return [centerX - size / 2, centerY - size / 2, size, size].map(v => v.toFixed(2)).join(" ");
    }

    async function renderOriginalShowcase(category) {
        if (category === showcaseCategory) return;   // 換頁時不用重畫
        showcaseCategory = category;
        await fontReady.catch(() => {});

        const lines = [...document.querySelectorAll(".phrase-line")];
        const phrases = lines.map(line => line.dataset.phrase || line.textContent);

        // 同一個字只處理一次（橫排、直排共用），全部平行載入
        const uniqueChars = [...new Set(phrases.join(""))].filter(char => char.trim());
        const glyphs = new Map(await Promise.all(
            uniqueChars.map(async char => [char, await buildShowcaseGlyph(char, category)])
        ));
        if (category !== showcaseCategory) return;   // 載入期間又切換了種類

        // 所有展示字共用同一個 viewBox（涵蓋全部工整字的範圍），
        // 字會放大到接近文字大小，但「一」「三」等字的相對大小與位置不變。
        const viewBox = sharedShowcaseViewBox([...glyphs.values()].filter(Boolean));
        if (viewBox) glyphs.forEach(glyph => glyph && glyph.svg.setAttribute("viewBox", viewBox));

        showcaseAnimations.forEach(animation => animation.kill());
        showcaseAnimations = [];

        lines.forEach((line, index) => {
            line.replaceChildren();
            for (const char of phrases[index]) {
                const glyph = glyphs.get(char);
                if (!glyph) {
                    line.append(char);   // 沒有 SVG：用字型顯示
                    continue;
                }
                // 橫排、直排各用一份複本
                const svg = glyph.svg.cloneNode(true);
                line.append(svg);
                const paths = [...svg.querySelectorAll("path")];
                showcaseAnimations.push(...paths.map((path, i) => gsap.to(path, {
                    morphSVG: glyph.targetPaths[i],
                    duration: 2,
                    ease: "expo.inOut",
                    repeat: -1,
                    yoyo: true
                })));
            }
        });
    }

    function createCard(pair, sourceSvg, targetSvg) {
        const sourcePaths = [...sourceSvg.querySelectorAll("path")];
        const targetPaths = [...targetSvg.querySelectorAll("path")];
        if (!sourcePaths.length || sourcePaths.length !== targetPaths.length) {
            throw new Error(`${pair.category}/${pair.label}.svg 正規化後的工整與潦草筆畫數量不一致（${sourcePaths.length} / ${targetPaths.length}），目前無法逐筆畫變形。`);
        }
        const card = document.createElement("figure");
        card.className = "svg-card";
        const caption = document.createElement("figcaption");
        caption.textContent = pair.label;
        sourceSvg.setAttribute("role", "img");
        sourceSvg.setAttribute("aria-label", `${pair.label}字體變形動畫`);
        sourceSvg.classList.add("glyph-svg");
        card.append(caption, sourceSvg);
        gallery.append(card);

        const animations = sourcePaths.map((sourcePath, index) => gsap.to(sourcePath, {
            morphSVG: targetPaths[index],
            duration: 2,
            ease: "expo.inOut",
            repeat: -1,
            yoyo: true
        }));
        currentAnimations.push(...animations);
    }
    
    function renderPagination(totalPages) {
        paginationNav.replaceChildren();
    
        function addPageButton(label, page, disabled = false, active = false) {
            const button = document.createElement("button");
    
            button.type = "button";
            button.className = "page-button";
            button.textContent = label;
            button.disabled = disabled;
    
            if (active) {
                button.classList.add("active");
                button.setAttribute("aria-current", "page");
            }
    
            button.addEventListener("click", () => {
                loadSelectedCategory(page);
            });
    
            paginationNav.append(button);
        }
    
        addPageButton("<<", 1, currentPage === 1);
    
        addPageButton("<", currentPage - 1, currentPage === 1);
    
        for (let page = 1; page <= totalPages; page++) {
            addPageButton(
                String(page),
                page,
                false,
                page === currentPage
            );
        }
    
        addPageButton(">", currentPage + 1, currentPage === totalPages);
    
        addPageButton(">>", totalPages, currentPage === totalPages);
    }

    
    async function loadSelectedCategory(page = currentPage) {
        if (isLoading) return;
    
        const category = categorySelect.value;
        if (!category) return;
    
        const allPairs = pairedByCategory.get(category) || [];
    
        const totalPages = Math.ceil(allPairs.length / PAGE_SIZE);
    
        if (totalPages === 0) {
            setStatus("找不到可顯示的字體。");
            paginationNav.replaceChildren();
            return;
        }
    
        currentPage = Math.max(1, Math.min(page, totalPages));
    
        const startIndex = (currentPage - 1) * PAGE_SIZE;
        const selected = allPairs.slice(
            startIndex,
            startIndex + PAGE_SIZE
        );
    
        isLoading = true;
        categorySelect.disabled = true;

        currentAnimations.forEach(animation => animation.kill());
        currentAnimations = [];
    

        gallery.replaceChildren();
    

        paginationNav.querySelectorAll("button").forEach(button => {
            button.disabled = true;
        });
    
        try {
            if (typeof MorphSVGPlugin === "undefined") {
                throw new Error(
                    "MorphSVGPlugin 載入失敗。請確認網路連線及 index.html 中的外掛網址。"
                );
            }
    
            await renderOriginalShowcase(category);
    
            setStatus(
                `正在載入「${category}」第 ${currentPage} / ${totalPages} 頁，共 ${selected.length} 個字…`
            );
    
            const failed = [];
    
            for (let i = 0; i < selected.length; i += 20) {
                const batch = selected.slice(i, i + 20);
    
                const results = await Promise.allSettled(
                    batch.map(async pair => {
                        const [rawSourceSvg, rawTargetSvg] = await Promise.all([
                            loadSvg(pair.source),
                            loadSvg(pair.target)
                        ]);
    
                        const sourceSvg = normalizeSvgForMorph(rawSourceSvg, 1);
                        const targetSvg = normalizeSvgForMorph(rawTargetSvg, 1.5);
    
                        createCard(pair, sourceSvg, targetSvg);
                    })
                );
    
                failed.push(
                    ...results.filter(result => result.status === "rejected")
                );
            }
    
            const successCount = selected.length - failed.length;
    
            setStatus(
                `完成：「${category}」第 ${currentPage} / ${totalPages} 頁，成功顯示 ${successCount} / ${selected.length} 個字`,
                failed.length
                    ? `${failed.length} 個字載入失敗，詳細原因請查看瀏覽器 Console。`
                    : `目前種類有 ${allPairs.length} 個配對字體，共 ${totalPages} 頁。`
            );
    
            failed.forEach(result => console.error(result.reason));
    
        } catch (error) {
            console.error(error);
            setStatus("載入失敗", error.message);
    
        } finally {
            isLoading = false;
            categorySelect.disabled = false;
    
            renderPagination(totalPages);
        }
    }
    async function initialize() {
        categorySelect.disabled = true;
        try {
            if (!config) throw new Error("找不到 config.js，請確認它位於 index.html 同一層目錄。");
            setStatus("正在搜尋同一個 GitHub Repository 的 font_dataset…");
        initFontSelector();
        const { paths } = await getRepositoryFiles();
        
        pairedByCategory = buildPairs(paths);
            populateCategorySelect();
            setStatus(`找到 ${pairedByCategory.size} 種字體種類，正在載入展示內容…`);
            await loadSelectedCategory();
        } catch (error) {
            console.error(error);
            setStatus("載入失敗", error.message);
        }
    }
    
    categorySelect.addEventListener("change", () => {
        currentPage = 1;
        loadSelectedCategory(1);
    });
    
    
    initialize();
})();
