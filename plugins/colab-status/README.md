# Colab 状态 · Colab Status

在 Paseo 左下角看 Google Colab 剩余计算单元（CU）和运行中的云端机器数。点开状态栏即可按账号查看余额、每小时 CU 消耗和机器列表。

![Paseo 侧栏中的 Colab 额度与机器数](assets/sidebar.png)

## 安装

先用运行 Paseo daemon 的 Ubuntu 用户安装并授权 `colab-ctl`。以下命令应能读出各账号的 `balance` 和 `sessions`。[colab-ctl 安装与授权](https://github.com/ms903/colab/blob/b11f00fb156230b628a12f0b67e48712cd3dd6d3/README.md)

```sh
colab-ctl status --all --json
```

已启用 Kit 注册表时，运行以下命令安装。此来源支持单独更新 Colab 状态。[Kit 注册表设置](../../docs/plugin-registry.md)

```sh
paseo plugin add ms903/colab-status
```

也可在 Paseo 的 Git 安装来源中粘贴 `git:ms903/paseo-kit:plugins/colab-status`，或在终端安装。

```sh
paseo plugin install git:ms903/paseo-kit:plugins/colab-status
```

## 看懂读数

- **剩余 CU** 汇总各账号的可用余额。展开可看到每个账号的余额和消耗速率（CU/h）。
- 有多个账号、余额均可用且合计大于零时，色条按各账号占总余额的比例分段，颜色对应下方账号。余额更新时，数字从上次读数平滑过渡，开启系统「减少动态效果」会直接显示新值。
- **消耗速度** 旁的折线按真实采样时间绘制。至少三个不同分钟的有效读数才会显示，旁边的时间是这段记录覆盖的时长。账号变化或读取速率中断后重新积累。
- **运行中机器** 按 Colab 返回的活动会话清点，包含浏览器中启动的云端机器。托管会话有匹配租约时可显示其硬件信息。
- 只配置了一个账号时，侧栏显示该账号的已知小计。查询失败时，上次读数带有时间标记；从未读到的数值显示为横线。

![Colab 各账号的额度和云端机器列表](assets/panel.png)

[余额变化实录](assets/balance-refresh.gif) · [手机深色界面](assets/panel-mobile.png)

在 **设置 → 当前主机 → 插件 → Colab 状态** 调整刷新间隔（1、2 或 5 分钟），也可开启侧栏的每小时消耗速率。默认每分钟刷新，消耗速率显示在详情中。

## 来源

daemon 调用 `colab-ctl status --all --json`，从活动会话和本机租约读取状态。[colab-ctl 状态实现](https://github.com/ms903/colab/blob/b11f00fb156230b628a12f0b67e48712cd3dd6d3/colab_kit/ctl.py#L127-L150)

界面将 Tremor Blocks 的 KPI Card 01 和 Grid List 06 移植为 React Native 组件。额度使用前者的标签与主副数值排版，机器列表使用后者的状态点和状态标签。账号余额分布与消耗速率折线分别借鉴了 CategoryBar 和 KPI Card 21。[CategoryBar](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/components/CategoryBar.tsx) · [KPI Card 01](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/kpi-cards/kpi-card-01.tsx) · [KPI Card 21](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/kpi-cards/kpi-card-21.tsx) · [Grid List 06](https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/grid-lists/grid-list-06.tsx) · [MIT 许可证](client/tremor/LICENSE)
