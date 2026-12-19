# 12 個目的地住宿區決策卡來源紀錄（Wave 4）

checked_on：2026-12-10。五語文案位於 `apps/web/lib/destination-decisions.json`，與既有東京（[adsense-tokyo-sources.md](adsense-tokyo-sources.md)）、首爾（[adsense-seoul-sources.md](adsense-seoul-sources.md)）、大阪／京都與台北（[adsense-osaka-taipei-sources.md](adsense-osaka-taipei-sources.md)）使用相同欄位、版面與編輯界線。

固定區域順序與 `apps/api/app/destinations/catalog.py` 一致：

- `taichung`：`中區`、`西區`、`草悟道`、`逢甲`
- `kaohsiung`：`鹽埕`、`前金`、`左營`、`三多商圈`
- `tainan`：`中西區`、`安平`、`孔廟`、`海安路`
- `kanazawa`：`金澤站`、`近江町`、`香林坊`、`東茶屋街`
- `hiroshima`：`紙屋町`、`八丁堀`、`廣島站`、`和平公園`
- `yokohama`：`港未來`、`關內／馬車道`、`中華街／元町`、`橫濱站`
- `kamakura`：`鎌倉站／小町通`、`長谷`、`北鎌倉`、`由比濱`
- `gyeongju`：`皇理團路`、`大陵苑`、`普門湖`、`佛國寺`
- `jeonju`：`韓屋村`、`南部市場`、`客理團路`、`完山公園`
- `chiang-rai`：`鐘樓`、`夜市`、`河畔`、`舊城`
- `da-lat`：`大叻市場`、`春香湖`、`第三坊`、`舊法國區`
- `hue`：`皇城`、`香江南岸`、`東巴市場`、`新城區`

所有官方觀光局、地方政府、世界遺產與軌道／機場參考頁均於 2026-12-10 UTC 以公開 HTTP 檢驗回傳 `200 OK`：

## 台灣（`taichung`、`kaohsiung`、`tainan`）
- Taichung Tourism — Official Portal: https://travel.taichung.gov.tw/en/
- Taichung Tourism — Fengjia Night Market: https://travel.taichung.gov.tw/en/attractions/intro/1235
- Taichung Metro — Route Map: https://www.tmrt.com.tw/metro-life/map
- Taiwan Tourism — Taichung: https://eng.taiwan.net.tw/m1.aspx?sNo=0002112
- Taiwan Railways — Official Portal: https://www.railway.gov.tw/tra-tip-web/tip?lang=EN_US
- Kaohsiung Travel — Official: https://khh.travel/en/
- Kaohsiung Travel — Pier-2 Art Center: https://khh.travel/en/attractions/detail/506/
- Kaohsiung Metro — Official: https://www.krtc.com.tw/eng/
- Taiwan Tourism — Kaohsiung: https://eng.taiwan.net.tw/m1.aspx?sNo=0002121
- Travel Tainan — Official Portal: https://www.twtainan.net/en/
- Travel Tainan — Anping Old Street: https://www.twtainan.net/en/attractions/detail/4507/
- Taiwan Tourism — Tainan: https://eng.taiwan.net.tw/m1.aspx?sNo=0002119

## 日本（`kanazawa`、`hiroshima`、`yokohama`、`kamakura`）
- Visit Kanazawa — Official Guide: https://visitkanazawa.jp/en/
- Visit Kanazawa — Attractions: https://visitkanazawa.jp/en/attractions/
- Visit Kanazawa — Omicho Market: https://visitkanazawa.jp/en/attractions/detail_50026.html
- Kenrokuen Garden — Official: https://shiro-niwa.pref.ishikawa.lg.jp/kenrokuen-garden/
- JR-WEST — Official Travel Info: https://www.westjr.co.jp/travel-information/en/
- Dive! Hiroshima — Official Guide: https://dive-hiroshima.com/en/
- Dive! Hiroshima — Explore: https://dive-hiroshima.com/en/explore/
- Hiroden — Streetcar Guide: https://www.hiroden.co.jp/en/
- Hiroshima Peace Memorial Museum: https://hpmmuseum.jp/?lang=eng
- UNESCO — Hiroshima Peace Memorial: https://whc.unesco.org/en/list/775/
- JNTO — Yokohama and Around: https://www.japan.travel/en/destinations/kanto/kanagawa/yokohama-and-around/
- Minatomirai Line — Official: https://www.mm21railway.co.jp/global/english/
- Yokohama City — Sightseeing & Culture: https://www.city.yokohama.lg.jp/kanko-bunka/
- Yokohama Municipal Subway: https://www.city.yokohama.lg.jp/kotsu/sub/
- JNTO — Kamakura and Around: https://www.japan.travel/en/destinations/kanto/kanagawa/kamakura-and-around/
- Kamakura City Tourist Association: https://www.trip-kamakura.com/
- Enoden — Official: https://www.enoden.co.jp/
- Kamakura City — Official: https://www.city.kamakura.kanagawa.jp/

## 韓國（`gyeongju`、`jeonju`）
- Visit Gyeongju — Official: https://www.gyeongju.go.kr/tour/
- UNESCO — Gyeongju Historic Areas: https://whc.unesco.org/en/list/976/
- UNESCO — Seokguram Grotto and Bulguksa Temple: https://whc.unesco.org/en/list/736/
- VISITKOREA — Official: https://english.visitkorea.or.kr/svc/main/index.do
- KORAIL — Official: https://www.korail.com/
- Jeonju Tourism Organization: https://www.jjto.or.kr/en/
- Visit Jeonju — Official: https://tour.jeonju.go.kr/

## 泰國與越南（`chiang-rai`、`da-lat`、`hue`）
- Chiang Rai Tourism Office (TAT Chiang Rai–Phayao): https://www.tourismchiangrai-phayao.com/
- Airports of Thailand — Mae Fah Luang Chiang Rai (CEI): https://chiangrai.airportthai.co.th/
- Chiang Rai Municipality — Official: https://www.chiangraicity.go.th/
- Vietnam Tourism — Da Lat: https://vietnam.travel/place-to-go/south-central-coast-central-highlands/dalat/
- Vietnam Tourism — Official Portal: https://vietnam.travel/
- Vietnam Tourism — Hue: https://vietnam.travel/place-to-go/north-central-coast/hue/
- UNESCO — Complex of Hué Monuments: https://whc.unesco.org/en/list/678/
- Vietnam Railways — Official: https://dsvn.vn/

## 界線

- 每列 `suitable`、`tradeoff`、`check` 為依官方觀光、世界遺產與軌道／機場結構整理的編輯比較與入住前核對提醒，非旅館評比或實住紀錄。
- 刻意不寫隨時可能變動的房價、車資、班距、精確車程分鐘數或「保證安靜／最方便」等承諾。
