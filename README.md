# B站抽奖维护 Loon 插件

在哔哩哔哩 App「我的 → 更多服务」里加「抽奖维护」入口，点开面板扫描转发动态，
只删已开奖的官方抽奖，未开奖自动锁定。原理同 Biliverse 哔哩万象：
改写「我的」页面数据塞入口，假地址 `app.bilibili.com/lottery-maintenance/` 返回面板。

## 订阅安装

Loon「配置 → 插件 → 添加插件」，填入订阅链接：

```
https://raw.githubusercontent.com/S-7-unm/bili-lottery-loon/main/BiliLottery.plugin
```

启用后把插件顺序排在 Biliverse Enhanced 后面，避免入口被过滤。
MITM 需解密 `app.bilibili.com`、`api.bilibili.com`（插件已声明）。

## 首次使用

打开 B 站 App →「我的 → 更多服务 → 抽奖维护」。
若提示没拿到登录凭据，先用 Safari 打开 bilibili.com 登录一次再回来。
凭据只存在手机 Loon 本地，不上传。

删除不可恢复；未开奖动态在面板里锁死勾不上。
