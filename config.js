// 網站設定：股價資料放在同一個 repo 的 data 分支，由 GitHub Actions 自動更新
window.PNL_CONFIG = {
  dataBase: "https://raw.githubusercontent.com/hskwnid006/side_project_stock/data/",
  storeKey: "side_project_stock.v1",
  // 盤中股價太久沒更新時，網站用使用者自己的鑰匙叫這個 repo 的「更新股價」開始跑（GitHub 的排程常常延遲）
  siteRepo: "hskwnid006/side_project_stock",
  workflow: "prices.yml",
};
