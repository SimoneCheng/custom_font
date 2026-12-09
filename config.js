window.FONT_DATA_CONFIG = {
    owner: "SimoneCheng",
    repo: "custom_font",
    branch: "main",
    datasetPath: "font_dataset",
    neatFolder: "工整",
    roughFolder: "潦草",
    // 字型選單：列出網站 fonts/ 資料夾裡要提供的字型（路徑相對於 index.html）。
    // 新增字型時，把檔案放進 fonts/，再在這裡加一行即可。
    fonts: [
        { name: "Merge1", file: "fonts/Merge1.ttf" },
        { name: "Merge2", file: "fonts/Merge2.ttf" },
        { name: "annieFm_expand", file: "fonts/annieFm_expand.woff2" }
    ],
    defaultFont: "Merge2",
    itemsPerCategory: 56,
    columns: 8,
    showcaseLines: ["去南湖會經過", "三國一帶"]
};
