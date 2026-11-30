# 部署说明 · 把「灯下」放到 Qoder Sites

这个应用是纯静态的：没有后端、不用构建、不用装依赖。整个 `outputs` 目录就是全部。

---

## 一、先在本机看一眼（不用命令行）

1. 打开 `outputs` 文件夹。
2. 双击 `index.html`。
3. 浏览器会先播一个翻书动画，然后进「首页」（当前版本 v3.1，包含首页 / 书房 / 手帐 / 我的，阅读页支持查词与长按翻译）。书架是空的就对了。

> 说明：双击打开时地址栏是 `file:///...`，Chrome / Edge 一般都能用。如果浏览器限制 `file://` 下的 IndexedDB（表现为书架永远为空、提示数据库错误），就在文件夹里开一个本地服务（`python -m http.server 8000`），或者直接部署到 Qoder Sites 后再用。

---

## 二、上传到 Qoder Sites

Qoder Sites 的入口名称各版本略有差别，找 **Sites / 部署 / Deploy** 这一类的按钮即可。核心只有三步：

### 第 1 步：打包

把 `outputs` 整个文件夹压缩成 zip：

- Windows：右键 `outputs` → 发送到 → 压缩(zipped)文件夹。
- 或者直接把整个文件夹拖进上传区（多数平台也支持拖文件夹）。

压缩包里应该是这样（`index.html` 必须在最外层，不要多套一层 `outputs/`）：

```
index.html
README.md
DEPLOY.md
css/
  base.css
  app.css
  home.css
  shelf.css
  reader.css
  journal.css
  profile.css
js/
  store.js
  library.js
  reader.js
  ai.js
  journal.js
  audio.js
  home.js
  profile.js
  app.js
assets/
  covers/
```

### 第 2 步：新建站点并上传

1. 登录 Qoder，进入 **Sites**（或「部署」）页面。
2. 点 **新建站点 / New Site / Deploy**。
3. 上传方式选 **上传文件 / Upload**，把上面那个 zip 或整个文件夹传上去。
4. 如果它问「构建命令 / Build command」：留空。
5. 如果它问「输出目录 / Output directory」：填 `.`（或者 `/`，有的平台叫 Public directory）。
6. 如果它问「框架 / Framework」：选 **Static / 静态 / 其他 / None**。

### 第 3 步：发布

1. 点 **发布 / Deploy / Publish**。
2. 等状态变成 **成功 / Live**，会得到一个网址，形如 `https://xxx.qoder.site`。
3. 用手机 Safari 打开这个网址，看能不能进书架。

---

## 三、发到手机上（可选，但推荐）

1. iPhone 用 Safari 打开部署好的网址。
2. 点底部的「分享」按钮 → **添加到主屏幕**。
3. 之后从桌面图标打开，就是全屏的 App 样子（没有地址栏）。

> 第一次打开是空的，因为数据存在这台设备的浏览器里（IndexedDB），不会跟着网址同步。

---

## 四、更新版本

改完文件后，回到 Qoder Sites 的站点页面，重新上传同一个目录 → 重新发布即可。网址不变。

- `index.html` 里 css/js 都带 `?v=13`，浏览器会当成新文件重新拉取。以后改版把 `?v=13` 统一加 1，能避免用户拿到旧脚本。
- 手机上如果还看到旧界面：Safari 里下拉刷新一次，或在「设置 → Safari → 清除历史记录与网站数据」之前先想清楚——这会连书和批注一起清掉。

> 注意：重新发布不会清掉你手机上的书和批注——它们存在浏览器本地，不在服务器上。

---

## 五、如果上传后是白屏

按顺序检查：

1. 站点根目录下是不是直接有 `index.html`（不是 `outputs/index.html`）。
2. `css/` 和 `js/` 是不是和 `index.html` 在同一层。
3. 平台有没有把「输出目录」设成了 `dist` 之类不存在的目录（改成 `.`）。

如果还是白屏：在电脑浏览器打开该网址，按 F12 → Console，把红色报错原文发给 Trae，不要自己猜。


## 六、功能与测试文档

每次升级前后请对照 [完整功能地图与回归测试清单](docs/功能地图与回归测试清单.md) 检查。该文档区分“代码已实现”和“设备已验证”，不要把待真机验证项目标记为通过。
