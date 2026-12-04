/**
 * 字體資料來源設定
 * 網站檔案與 font_dataset 放在同一個 GitHub Repository 根目錄時，
 * owner / repo 會從 GitHub Pages 網址自動判斷。
 */
window.FONT_DATA_CONFIG = {
    owner: "SimoneCheng",
    repo: "custom_font",
    branch: "main",
    datasetPath: "font_dataset",
    neatFolder: "工整",
    roughFolder: "潦草",
    columns: 7,
    // 原始展示文字。資料集中有對應潦草 SVG 就使用 SVG，否則使用原專案字型。
    showcaseLines: ["去南湖會經過", "三國一帶"]
};
