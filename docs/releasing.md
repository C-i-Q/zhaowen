# 朝闻 Zhaowen · Windows 发布与更新

官方仓库是 [C-i-Q/zhaowen](https://github.com/C-i-Q/zhaowen)。从[最新正式版](https://github.com/C-i-Q/zhaowen/releases/latest)下载的程序已绑定这个仓库。客户端读取最新的正式 Release，只有版本号严格高于本机时才提示更新。提交代码、打标签或发布预览版都不会单独触发提醒。

## 手动发布（当前方式）

建议在 Windows x64 的全新检出目录中操作，使用 Node.js 24、npm、Git 和已登录的 GitHub CLI。发布前确认 `git remote -v` 和 `gh auth status` 的账号及仓库正确。若正在运行本地 `release/win-unpacked/朝闻.exe`，先从托盘退出，或用另一份干净的源码构建。

1. 先测试变更。使用 `npm.cmd version patch --no-git-tag-version` 将修订号递增，例如 `1.0.0` 变为 `1.0.1`。核对 `package.json`、`package-lock.json`、更新说明及 README 的下载入口，将本次变更提交到 `main`，再在该提交上构建。
2. 在同一个 PowerShell 窗口中执行下面的命令。**每一步确认成功后再继续**。构建用 `ZHAOWEN_REPOSITORY` 固定更新来源，不需要任何模型或搜索密钥。

   ```powershell
   $repo = 'C-i-Q/zhaowen'
   $env:ZHAOWEN_REPOSITORY = $repo
   $v = (Get-Content -Raw -Encoding UTF8 package.json | ConvertFrom-Json).version
   $tag = "v$v"
   npm.cmd ci
   npm.cmd run format:check
   npm.cmd run typecheck
   npm.cmd test
   npm.cmd run build
   npm.cmd run test:desktop
   npm.cmd run test:windows
   npm.cmd run dist:win
   npm.cmd run test:packaged
   ```

3. 确认 `git status --short` 无未提交的发布变更，所选标签和 Release 均不存在。只上传下列三个文件。GitHub 会另行提供该标签的源代码。先上传草稿，在草稿页核对附件、版本号和中文更新说明。

   ```powershell
   git push origin main
   git tag $tag
   git push origin $tag
   $setup = "release/Zhaowen-Setup-$v-x64.exe"
   $zip = "release/Zhaowen-$v-x64.zip"
   Get-FileHash -Algorithm SHA256 $setup,$zip
   Get-Content release/SHA256SUMS.txt
   gh release create $tag --repo $repo --verify-tag --draft --title "朝闻 $tag" --generate-notes $setup $zip release/SHA256SUMS.txt
   gh release view $tag --repo $repo --json isDraft,tagName,assets
   ```

4. 确认安装包、ZIP 的文件长度和 GitHub 报告的 `digest` 与本机一致后，才公开发布。避免替换已发布的同版本二进制；如有修复，使用新版本号。

   ```powershell
   gh release edit $tag --repo $repo --draft=false --latest
   gh api "repos/$repo/releases/latest" --jq '.tag_name'
   ```

5. 从公开页面复核下载和 SHA-256，在隔离的旧版本上检查识别、安装重启和数据保留。更新[开发与发布记录](development.md)，记录标签、提交、下载地址、构建方式、已验证行为和未覆盖项。

## 可选的 GitHub Actions 自动发布

当前仓库把发布定义保存在 [`.github/windows-release.yml`](../.github/windows-release.yml)，供维护者启用。此位置不会触发自动发布。**客户端更新检查与安装不依赖 GitHub Actions。**

如需让后续标签自动发布，由有工作流写入权限的维护者先审查模板，将它移动至 `.github/workflows/windows-release.yml`，同步更新本文中的链接，提交并推送。仓库需允许运行 Actions 和发布任务写入 Releases。若通过 GitHub CLI 登录且缺少 `workflow` 权限，按 GitHub 的授权提示完成确认。

启用后只需提交版本变更并推送对应标签。工作流会在 Windows 上用 `GITHUB_REPOSITORY` 绑定仓库并构建、测试，另一个作业核对摘要后发布。此时不要再同时手动创建同一版本的 Release。自动发布使用 GitHub 为工作流提供的 `GITHUB_TOKEN`，无需模型、搜索或个人令牌。

如需单独导出源码，可执行 `npm.cmd run dist:source`。打包工具按路径和文件类型筛选，请自行确认新增文件中没有个人配置和私密资料。

## 用户端行为

- 绑定仓库后，正式版启动、唤醒或联网时检查是否到期；成功后 24 小时内不重复自动查询，失败后至少等待 3 小时。可在「阅读偏好 → 关于与更新」关闭自动检查，也可随时手动检查。
- 新版会在左下角和提醒中心出现。仅在用户点击「安装并重启」后下载，下载中可以取消。系统通知受设置、免打扰和 Windows 权限限制。没有可用的安装包时会保留新版提示并说明原因。
- 客户端校验正式版本号、GitHub 仓库、下载地址与重定向目标、安装包长度及 GitHub API 提供的 SHA-256。安装前再次读取元数据；同一标签下的包变更需要重新确认。下载限制为 260 MiB，暂存目录在用户数据的 `updates/` 内。成功校验后调用 NSIS 当前用户安装程序，退出旧进程、升级并重新打开朝闻。免安装版通过此操作切换为安装版，旧解压目录仍会保留。希望继续免安装使用时，可手动解压新版 ZIP。
- 用户资料在 `%APPDATA%\朝闻\`。避免在升级过程中强制断电。升级出现问题时，先退出程序并备份整个数据目录，然后用同一发布页的安装程序重新安装。
- 当前没有 Windows 代码签名证书。SHA-256 可检查下载是否与该仓库发布的附件一致；作者身份和发布权限取决于 GitHub 仓库的安全。公开发布前建议启用双重认证、保护发布标签、检查工作流变更，并考虑 Authenticode 签名。请勿信任来历不明的仓库。

参考：[最新发布 API](https://docs.github.com/en/rest/releases/releases#get-the-latest-release) · [发布附件与摘要](https://docs.github.com/en/rest/releases/assets#get-a-release-asset) · [工作流环境变量](https://docs.github.com/en/actions/reference/workflows-and-actions/variables) · [gh release create](https://cli.github.com/manual/gh_release_create)
