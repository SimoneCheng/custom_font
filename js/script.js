(() => {
    "use strict";

    const config = window.FONT_DATA_CONFIG;
    const gallery = document.getElementById("gallery");
    const statusText = document.getElementById("statusText");
    const statusDetail = document.getElementById("statusDetail");
    const categorySelect = document.getElementById("categorySelect");
    const selectionCount = document.getElementById("selectionCount");

    let currentAnimations = [];
    // 無限捲動狀態
    const PAGE_SIZE = 56;          // 每次往下捲動載入 56 個字（8 行 × 7 個）
    const FETCH_CONCURRENCY = 8;   // 同時下載的字數
    let pendingPairs = [];         // 尚未載入的字
    let totalCount = 0;
    let shownCount = 0;
    let failedCount = 0;
    let currentCategory = "";
    let generation = 0;            // 切換種類時遞增，用來丟棄舊種類還在跑的載入
    let pageLoading = false;
    let pairedByCategory = new Map();
    let roughGlyphsByLabel = new Map();
    const svgTextCache = new Map();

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

    // 依 Unicode 編碼排序：注音 ㄅㄆㄇ、假名あいう、漢字依部首筆畫。
    function sortPairs(pairs) {
        const key = pair => [...decodeLabel(pair.label)].map(ch => ch.codePointAt(0));
        return [...pairs].sort((a, b) => {
            const ka = key(a), kb = key(b);
            for (let i = 0; i < Math.min(ka.length, kb.length); i++) if (ka[i] !== kb[i]) return ka[i] - kb[i];
            return ka.length - kb.length;
        });
    }

    function githubRawUrl(path) {
        const { owner, repo } = getRepositoryInfo();
        const encodedPath = path.split("/").map(encodeURIComponent).join("/");
        return `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(config.branch)}/${encodedPath}`;
    }

    async function getRepositoryFiles() {
        const { owner, repo } = getRepositoryInfo();
        const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(config.branch)}?recursive=1`;
        const response = await fetch(apiUrl, {
            headers: { "Accept": "application/vnd.github+json" },
            cache: "no-store"
        });
        if (!response.ok) {
            if (response.status === 404) throw new Error("找不到 Repository 或 branch。請確認 font_dataset 與網站位於同一個公開 Repository，且 branch 設定正確。");
            if (response.status === 403) throw new Error("GitHub API 暫時無法存取，可能已達未登入 API 請求限制，請稍後再試。");
            throw new Error(`GitHub API 回應錯誤：HTTP ${response.status}`);
        }
        const data = await response.json();
        if (data.truncated) throw new Error("GitHub 回傳的檔案清單遭到截斷，無法完整搜尋資料集。");
        return (data.tree || [])
            .filter(item => item.type === "blob" && item.path.toLowerCase().endsWith(".svg"))
            .map(item => item.path);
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
        for (const [category, files] of byCategory) {
            const pairs = [];

            // 展示原始句子只需要潦草 SVG，因此即使沒有對應工整字，也先收錄潦草字。
            for (const [filename, roughPath] of files.rough) {
                const label = filename.replace(/\.svg$/i, "");
                if (!roughGlyphsByLabel.has(label)) roughGlyphsByLabel.set(label, []);
                roughGlyphsByLabel.get(label).push({ category, path: roughPath });
            }

            // 下方 56 個字的 Morph 動畫則必須同時有工整與潦草版本。
            for (const [filename, source] of files.neat) {
                const target = files.rough.get(filename);
                if (!target) continue;
                const label = filename.replace(/\.svg$/i, "");
                pairs.push({ label, category, source, target });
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
        selectionCount.textContent = `顯示該種類全部的字｜每行 7 個｜往下捲動自動載入`;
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

    // 將 SVG 暫時放入畫面外的測量區，讓瀏覽器計算真實筆畫範圍。
    // 不假設 SVG 一定是 300x300、900x900，也不要求使用者知道元素種類。
    const SVG_NS = "http://www.w3.org/2000/svg";
    const NORMALIZED_SIZE = 300;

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

    // 將常見 SVG 幾何元素轉成 path，讓 path、line、polyline、polygon、rect、circle、ellipse
    // 都能進入同一套 MorphSVG 正規化流程。保留原本的 class、style、transform 等屬性。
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

    function normalizeSvgForMorph(svg) {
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
                // 取樣間距（原始座標）。同一條子路徑上相鄰兩點的直線距離一定 ≤ step，
                // 若距離明顯大於 step，代表跨過了 M（新筆畫）。
                // 必須在「縮放前」判斷：小字（聲調、標點）放大倍率很高，縮放後再比固定門檻會誤判。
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
            // 不放大、不置中：工整與潦草 SVG 都使用同一套 0~300 座標，
            // 直接沿用原始座標，聲調、標點會維持原本的大小與位置。

            const normalizedSvg = document.createElementNS(SVG_NS, "svg");
            normalizedSvg.setAttribute("viewBox", `0 0 ${NORMALIZED_SIZE} ${NORMALIZED_SIZE}`);
            normalizedSvg.setAttribute("preserveAspectRatio", "xMidYMid meet");
            normalizedSvg.setAttribute("xmlns", SVG_NS);
            normalizedSvg.classList.add("glyph-svg");

            for (const record of pathRecords) {
                const points = record.points;
                // 對不連續的子路徑重新起筆，避免把不同筆畫錯誤連成一條線。
                const commands = [];
                for (const point of points) {
                    commands.push(`${point.breakBefore ? "M" : "L"} ${point.x.toFixed(3)} ${point.y.toFixed(3)}`);
                }
                if (record.closed && points.length > 2) commands.push("Z");
                const normalizedPath = document.createElementNS(SVG_NS, "path");
                normalizedPath.setAttribute("d", commands.join(" "));
                for (const [property, value] of Object.entries(record.styles)) {
                    normalizedPath.setAttribute(property, value);
                }
                normalizedSvg.append(normalizedPath);
            }
            return normalizedSvg;
        } finally {
            unmountAfterMeasurement(svg);
        }
    }

    // 原始句子優先採用 font_dataset 中的潦草 SVG；該字不存在才退回原始網頁字型。
async function renderOriginalShowcase() {

    // 等待自訂字體載入完成
    if (document.fonts) {
        await document.fonts.load(
            '48pt "Afont115598018"'
        );
    }

    const phraseLines = document.querySelectorAll(".phrase-line");

    phraseLines.forEach(line => {

        const phrase = line.dataset.phrase || line.textContent;

        // 保留原始文字，交由 CSS 字體 fallback 處理缺字
        line.textContent = phrase;

    });
}

    // 檔名無法使用的符號（# % . / ? \）在資料集中以 U+XX 命名，顯示時還原成原字元。
    function decodeLabel(label) {
        const match = /^U\+([0-9A-F]{2,6})$/i.exec(label);
        return match ? String.fromCodePoint(parseInt(match[1], 16)) : label;
    }

    const SYMBOL_NAMES = {
        "ˉ": "一聲", "ˊ": "二聲", "ˇ": "三聲", "ˋ": "四聲", "˙": "輕聲",
        "\u3099": "濁音", "\u309A": "半濁音", "゛": "濁音", "゜": "半濁音", "・": "中點", "゠": "雙連字符",
        "、": "頓號", "。": "句號", "，": "逗號", "：": "冒號", "；": "分號", "！": "驚嘆號", "？": "問號",
        "…": "刪節號", "─": "破折號", "～": "波浪號", "＿": "底線",
        "「": "上引號", "」": "下引號", "『": "雙上引號", "』": "雙下引號",
        "《": "書名號", "》": "書名號", "〈": "篇名號", "〉": "篇名號", "（": "括號", "）": "括號"
    };

    // 聲調、標點等小符號單獨當標題時幾乎看不到，補上名稱或 Unicode 編碼。
    function captionFor(label) {
        const char = decodeLabel(label);
        const isMark = /^\p{M}$/u.test(char);
        const display = isMark ? `◌${char}` : char;   // 組合用符號需要底字才看得到
        const needsHint = SYMBOL_NAMES[char] || !/^[\p{L}\p{N}]+$/u.test(char);
        if (!needsHint) return { text: char, hint: "" };
        const hint = SYMBOL_NAMES[char] || `U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`;
        return { text: display, hint };
    }

    // 畫面外的字卡暫停動畫，避免上千個 GSAP 動畫同時跑。
    const cardAnimations = new WeakMap();
    const visibilityObserver = new IntersectionObserver(entries => {
        for (const entry of entries) {
            const tweens = cardAnimations.get(entry.target);
            if (!tweens) continue;
            for (const tween of tweens) entry.isIntersecting ? tween.resume() : tween.pause();
        }
    }, { rootMargin: "200px 0px" });

    // 放在圖庫最下方的哨兵元素，接近畫面時載入下一批。
    const sentinel = document.createElement("div");
    sentinel.className = "scroll-sentinel";
    sentinel.setAttribute("aria-live", "polite");
    gallery.after(sentinel);
    const sentinelObserver = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) loadNextPage();
    }, { rootMargin: "800px 0px" });
    sentinelObserver.observe(sentinel);

    // 備援：部分瀏覽器／環境（例如 Firefox 開 file://）IntersectionObserver 不一定會觸發，
    // 所以捲動或縮放視窗時也檢查一次。
    let scrollCheckQueued = false;
    function checkSentinelOnScroll() {
        if (scrollCheckQueued) return;
        scrollCheckQueued = true;
        requestAnimationFrame(() => {
            scrollCheckQueued = false;
            if (sentinelNearViewport()) loadNextPage();
        });
    }
    window.addEventListener("scroll", checkSentinelOnScroll, { passive: true });
    window.addEventListener("resize", checkSentinelOnScroll, { passive: true });

    function sentinelNearViewport() {
        return sentinel.getBoundingClientRect().top < window.innerHeight + 800;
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
        const { text, hint } = captionFor(pair.label);
        caption.textContent = text;
        if (hint) {
            const hintEl = document.createElement("span");
            hintEl.className = "caption-hint";
            hintEl.textContent = hint;
            caption.append(hintEl);
        }
        sourceSvg.setAttribute("role", "img");
        sourceSvg.setAttribute("aria-label", `${hint || text}字體變形動畫`);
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
        cardAnimations.set(card, animations);
        visibilityObserver.observe(card);
    }

    function updateProgress() {
        const done = !pendingPairs.length;
        setStatus(
            `${currentCategory}：已顯示 ${shownCount} / ${totalCount} 個字`,
            [
                done ? "已全部載入。" : "往下捲動會自動載入更多。",
                failedCount ? `${failedCount} 個字載入失敗，詳細原因請查看瀏覽器 Console。` : ""
            ].filter(Boolean).join(" ")
        );
        if (pageLoading) {
            sentinel.textContent = "載入中…";
        } else if (!done) {
            // 手動備援：自動載入沒有觸發時，也可以按按鈕。
            const button = document.createElement("button");
            button.type = "button";
            button.className = "load-more";
            button.textContent = `載入更多（還有 ${pendingPairs.length} 個字）`;
            button.addEventListener("click", () => loadNextPage());
            sentinel.replaceChildren(button);
        } else {
            sentinel.textContent = totalCount ? `已顯示全部 ${shownCount} 個字` : "";
        }
    }

    async function loadNextPage() {
        if (pageLoading || !pendingPairs.length) return;
        const myGeneration = generation;
        pageLoading = true;
        updateProgress();
        const page = pendingPairs.splice(0, PAGE_SIZE);
        try {
            for (let i = 0; i < page.length; i += FETCH_CONCURRENCY) {
                const batch = page.slice(i, i + FETCH_CONCURRENCY);
                const results = await Promise.allSettled(batch.map(async pair => {
                    const [rawSourceSvg, rawTargetSvg] = await Promise.all([loadSvg(pair.source), loadSvg(pair.target)]);
                    return { pair, sourceSvg: normalizeSvgForMorph(rawSourceSvg), targetSvg: normalizeSvgForMorph(rawTargetSvg) };
                }));
                if (myGeneration !== generation) return;   // 使用者已切換種類
                for (const result of results) {
                    try {
                        if (result.status === "rejected") throw result.reason;
                        const { pair, sourceSvg, targetSvg } = result.value;
                        createCard(pair, sourceSvg, targetSvg);
                        shownCount++;
                    } catch (error) {
                        failedCount++;
                        console.error(error);
                    }
                }
                updateProgress();
            }
        } finally {
            if (myGeneration === generation) {
                pageLoading = false;
                updateProgress();
                // 螢幕很高、載完一批哨兵仍在畫面附近時，繼續載下一批。
                if (pendingPairs.length && sentinelNearViewport()) requestAnimationFrame(() => loadNextPage());
            }
        }
    }

    async function loadSelectedCategory() {
        const category = categorySelect.value;
        if (!category) return;
        const myGeneration = ++generation;
        pageLoading = false;
        currentAnimations.forEach(animation => animation.kill());
        currentAnimations = [];
        visibilityObserver.disconnect();
        gallery.replaceChildren();

        try {
            if (typeof MorphSVGPlugin === "undefined") throw new Error("MorphSVGPlugin 載入失敗。請確認網路連線及 index.html 中的外掛網址。");
            await renderOriginalShowcase(category);
            if (myGeneration !== generation) return;   // 等待期間又切換了種類
            currentCategory = category;
            pendingPairs = sortPairs(pairedByCategory.get(category) || []);
            totalCount = pendingPairs.length;
            shownCount = 0;
            failedCount = 0;
            updateProgress();
            await loadNextPage();
        } catch (error) {
            console.error(error);
            setStatus("載入失敗", error.message);
        }
    }

    async function initialize() {
        categorySelect.disabled = true;
        try {
            if (!config) throw new Error("找不到 config.js，請確認它位於 index.html 同一層目錄。");
            setStatus("正在搜尋同一個 GitHub Repository 的 font_dataset…");
            const paths = await getRepositoryFiles();
            pairedByCategory = buildPairs(paths);
            populateCategorySelect();
            setStatus(`找到 ${pairedByCategory.size} 種字體種類，正在載入展示內容…`);
            await loadSelectedCategory();
        } catch (error) {
            console.error(error);
            setStatus("載入失敗", error.message);
        }
    }

    categorySelect.addEventListener("change", loadSelectedCategory);
    initialize();
})();
