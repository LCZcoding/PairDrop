# PairDrop 主分支 CI/CD

## 一次普通改动怎么上线

先在功能分支改代码，推送后开一个目标为 `master` 的 PR。GitHub 的 **Room CI** 会检查合并预览。确认检查通过后合并，GitHub 会再检查一次 `master` 上最终的提交。需要上线时，再手动启动 **PairDrop Azure deployment**。

```text
功能分支 → 向 master 提 PR → CI → 合并 → master CI
需要上线时 → 手动运行发布工作流 → 验证提交 → Azure 预检或正式发布
```

Room CI 在 Node.js 22 下按锁文件安装依赖，运行单人房和双人信令重连测试，再检查浏览器缓存脚本和部署脚本的语法。在 GitHub 的 Actions 页面打开 **Room CI → Room regression checks**，展开 **Test public rooms and signaling reconnect** 就能看到两条测试各自的结果。校园 Wi-Fi、手机移动数据和 TURN 选路由上线后的真实设备验证。

- [Room CI 工作流](../.github/workflows/pairdrop-ci.yml)定义 PR 和主分支推送如何触发检查。
- [Azure 发布工作流](../.github/workflows/pairdrop-ci-deploy.yml)只接受本仓库的 `master`，手动启动时复用同一个提交上的 Room CI。
- [Azure 部署脚本](../scripts/deploy-pairdrop.sh)在服务器上核对提交、准备依赖、快进 `master`、重启 PairDrop 并检查服务。部署失败会尝试恢复旧提交和依赖。

## 首次接线

这一节需要 Azure 管理员执行。现有服务器工作区是 `/opt/pairdrop`，预期位于 `master` 且跟踪 `origin/master`。发布账号负责更新这一个工作区。PairDrop 本身继续由 systemd 以 `pairdrop` 账号运行。

### 1. 安装发布脚本和账号

先通过现有的 MobaXterm 会话检查服务器工作区。第一条应显示 `## master...origin/master`，然后从已合并的 `master` 安装发布脚本。

```bash
(
  set -e
  cd /opt/pairdrop
  git status --short --branch
  git fetch --no-tags origin refs/heads/master:refs/remotes/origin/master
  script=$(mktemp)
  trap 'rm -f "$script"' EXIT
  git show origin/master:scripts/deploy-pairdrop.sh > "$script"
  sudo install -o root -g root -m 0755 "$script" /usr/local/bin/deploy-pairdrop
  echo '部署脚本已安装'
)
```

确认脚本安装成功后，创建专用账号并授权它更新 PairDrop 工作区。这一步会改变 `/opt/pairdrop` 的所有者，之后手动操作该仓库也使用这个账号。

```bash
sudo adduser --disabled-password --gecos '' pairdrop-deploy
sudo chown -R pairdrop-deploy:pairdrop-deploy /opt/pairdrop
sudo install -d -o pairdrop-deploy -g pairdrop-deploy -m 0700 /home/pairdrop-deploy/.ssh
sudo -u pairdrop-deploy -H touch /home/pairdrop-deploy/.ssh/authorized_keys
sudo chmod 0600 /home/pairdrop-deploy/.ssh/authorized_keys
sudo -u pairdrop-deploy -H git -C /opt/pairdrop status --short --branch
sudo -u pairdrop test -r /opt/pairdrop/server/index.js && echo 'PairDrop 可以读取代码'
```

执行 `sudo visudo -f /etc/sudoers.d/pairdrop-deploy` 并添加一行。它给发布账号授权的是重启 PairDrop 的这条具体命令。

```text
pairdrop-deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart pairdrop.service
```

### 2. 配置发布专用密钥

在 Windows 生成一把供 GitHub Actions 使用的 Ed25519 密钥，文件放在仓库之外。为允许无人值守运行，这把专用密钥的口令留空。

```powershell
ssh-keygen -t ed25519 -f "$env:USERPROFILE\.ssh\pairdrop-actions" -C "pairdrop-actions"
```

在 Azure 用 `sudoedit /home/pairdrop-deploy/.ssh/authorized_keys` 追加下面一行，把占位符替换为新建的 `pairdrop-actions.pub` 整行。这个公钥条目限制 SSH 只能调用部署脚本，并禁用交互终端和端口转发。

```text
restrict,command="/usr/local/bin/deploy-pairdrop" <完整的 ssh-ed25519 公钥行>
```

### 3. 填写 GitHub 发布环境

用 **Settings → Environments → pairdrop-production**。环境的部署分支设置为 `master`。

- 环境变量 `PAIRDROP_SSH_HOST` 填 MobaXterm 使用的 Azure 地址。
- 环境变量 `PAIRDROP_SSH_PORT` 只在 SSH 使用自定义端口时填写。缺省时用 22。
- 环境变量 `PAIRDROP_SSH_KNOWN_HOSTS` 填 `主机名 ssh-ed25519 公钥`。主机名与 `PAIRDROP_SSH_HOST` 一致。自定义端口用 `[主机名]:端口`。服务器公钥从已信任的 Azure 会话读取 `/etc/ssh/ssh_host_ed25519_key.pub`。
- 环境 Secret `PAIRDROP_SSH_PRIVATE_KEY` 填新建的 `pairdrop-actions` 私钥文件完整内容，包含首尾行。

GitHub 托管运行器需要能访问服务器的 SSH 端口。如果预检的 SSH 步骤超时，可以从运行日志区分网络超时、主机密钥验证和账号公钥认证。

## 预检与正式发布

1. 打开 **Actions → PairDrop Azure deployment → Run workflow**，分支选择 `master`。第一次保留默认勾选的 `verify_only`。GitHub 会重新检查选择的提交，Azure 会检查 SSH 权限、工作区和本机健康状态，最后 GitHub 会从公网检查 HTTPS。看到 `Deployment preflight passed` 表示预检成功。
2. 需要正式上线时，选房间没人使用的时间，取消勾选 `verify_only`。服务器只接受当时 `origin/master` 上和这次 CI 一致的提交。如果你等到另一个提交合入了主分支，请为新的主分支提交重新运行。正式发布会重启 PairDrop，内存中的临时房间会清空。
3. 发布结束后查看部署日志里的提交号，从电脑和手机入房传一个小文件。跨网测试时确认 TURN 凭据有效，记录它实际使用了直连还是中继。

如果本机健康检查失败，脚本会尝试把服务器本地的 `master` 和依赖恢复到之前的版本。恢复通过时，GitHub 仍把那次发布标为失败，日志会打印恢复到的提交。若失败发生在最后的公网 HTTPS 检查，先看 Nginx 转发和 PairDrop 服务日志。

在 Azure 核对当前提交用 `sudo -u pairdrop-deploy -H git -C /opt/pairdrop log -1 --oneline`。核对服务日志用 `sudo journalctl -u pairdrop -n 40 --no-pager`。记录故障时，保留 GitHub 运行链接、Git 提交号和第一个失败步骤。

## 迁移记录

- 2026 年 11 月 30 日，功能分支的[第一次 Room CI](https://github.com/LCZcoding/PairDrop/actions/runs/46344336043)通过，两条测试均为 `ok`。随后[PR #1](https://github.com/LCZcoding/PairDrop/pull/1)保留提交历史合入 `master`，提交为 `5d54646`。
- Azure 通过已有的 MobaXterm 会话切到 `master`，终端返回 `master...origin/master`、`5d54646`、`active` 和 `HTTP 200`。当时 Git 只跟踪旧功能分支，先执行 `git remote set-branches --add origin master`，再执行 `git branch --set-upstream-to=origin/master master`，成功建立了主分支跟踪。
- 这次手动切分支涉及 CI 和测试，运行代码、依赖和启动命令相同，PairDrop 进程继续运行。切换后公网配置接口返回 HTTP 200，WebSocket 握手返回 HTTP 101。
- MobaXterm 在切换期间曾中断。恢复后观察到它在系统代理开启时通过 WLAN 直连 Azure 的 22 端口，先前中断的位置仍待确认。
