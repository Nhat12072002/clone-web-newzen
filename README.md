<div align="center">

<img src="desktop/icon.png" width="104" height="104" alt="Biểu tượng NewZen Clone">

# NewZen Clone

**Tải toàn bộ file và thư mục của một project NewZenSite về máy thành một project bình thường, rồi cập nhật thay đổi mới chỉ bằng một cú bấm.**

[![Tải bản mới nhất](https://img.shields.io/github/v/release/Nhat12072002/clone-web-newzen?label=t%E1%BA%A3i%20v%E1%BB%81&style=for-the-badge&color=22d3ee&labelColor=0b1324)](https://github.com/Nhat12072002/clone-web-newzen/releases/latest)
[![Kiểm thử](https://img.shields.io/github/actions/workflow/status/Nhat12072002/clone-web-newzen/ci.yml?branch=main&label=ki%E1%BB%83m%20th%E1%BB%AD&style=for-the-badge&labelColor=0b1324)](https://github.com/Nhat12072002/clone-web-newzen/actions/workflows/ci.yml)
[![Windows 10 và 11](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?style=for-the-badge&logo=windows&labelColor=0b1324)](#cài-đặt)

[Cài đặt](#cài-đặt) · [Hướng dẫn sử dụng](#hướng-dẫn-sử-dụng) · [Cập nhật project](#cập-nhật-project-đã-tải) · [Dòng lệnh](#dùng-bằng-dòng-lệnh) · [Xử lý sự cố](#xử-lý-sự-cố)

</div>

<p align="center">
  <img src="docs/images/app-window.png" alt="Cửa sổ NewZen Clone đang tải một project" width="920">
</p>

NewZen Clone đọc trang **Developer → Files** của một project trên dashboard NewZenSite và chép toàn bộ file về máy, giữ nguyên cây thư mục. Bản tải về là một project bình thường: mở bằng VS Code, chạy, sửa như mọi project khác. Khi trên web có thay đổi, bấm **Cập nhật**: công cụ so sánh với bản trên web và chỉ thay ở máy những file đã đổi, giống `git pull`.

Công cụ **chỉ đọc**. Nó chỉ gửi request GET, không bao giờ sửa, xoá hay upload gì lên web.

## Mục lục

- [Tính năng](#tính-năng)
- [Cài đặt](#cài-đặt)
- [Hướng dẫn sử dụng](#hướng-dẫn-sử-dụng)
- [Cập nhật project đã tải](#cập-nhật-project-đã-tải)
- [Dùng bằng dòng lệnh](#dùng-bằng-dòng-lệnh)
- [Dữ liệu được lưu ở đâu](#dữ-liệu-được-lưu-ở-đâu)
- [Bảo mật và quyền riêng tư](#bảo-mật-và-quyền-riêng-tư)
- [Xử lý sự cố](#xử-lý-sự-cố)
- [Dành cho nhà phát triển](#dành-cho-nhà-phát-triển)

## Tính năng

- **Ứng dụng Windows hoàn chỉnh.** Cài bằng một file `.exe`, mở từ Desktop hoặc Start Menu. Không cần cài Node.js, không có cửa sổ dòng lệnh nào phải để chạy kèm.
- **Đăng nhập không vướng captcha.** Ứng dụng dùng lại phiên của trình duyệt bạn đang đăng nhập NewZenSite: mở một trang, nhấn `Ctrl+A` rồi `Ctrl+C` là xong. Không cần nhập mật khẩu.
- **Xem trước khi tải.** Tên project, tên miền, số file theo từng loại, cây thư mục. Bạn chọn đúng những thư mục cần lấy.
- **Tải nhanh, theo dõi trực tiếp.** Tải song song nhiều file, hiện phần trăm, tốc độ và thời gian còn lại. Tiến độ hiện cả trên thanh taskbar, và Windows báo khi tải xong. Có thể dừng giữa chừng rồi tải tiếp.
- **Cập nhật thông minh.** Mỗi lần cập nhật, công cụ tải lại mọi file đã chọn để so sánh (nên mất thời gian gần bằng lần tải đầu), rồi chỉ thay ở máy những file đã đổi trên web. File bạn đang sửa ở máy được giữ, trừ khi bạn bật **Lấy bản web…** và web cũng đã đổi hoặc đã xoá file đó (khi đó bản của bạn được sao lưu vào `.newzen/backup/` trước). Khi cả hai bên cùng sửa một file, bản web được để riêng cho bạn tự gộp.
- **Có sẵn git.** Mỗi project tải về là một git repo có sẵn commit đầu tiên. Ứng dụng commit mỗi lần cập nhật, nên `git show` (hoặc `git log -p`) cho thấy trên web vừa đổi gì. Nếu tắt **Commit các file vừa cập nhật**, hoặc chạy `newzen pull` không có `--commit`, xem bằng `git status` (file mới) và `git diff` (file đã sửa hoặc đã xoá).
- **Dòng lệnh cho người cần tự động hoá.** Các lệnh `newzen clone`, `newzen pull`… dùng chung lõi với ứng dụng.

## Cài đặt

Tải file cài đặt ở trang **[Releases mới nhất](https://github.com/Nhat12072002/clone-web-newzen/releases/latest)**:

| File | Dùng khi |
| --- | --- |
| `NewZen-Clone-Setup-<phiên bản>.exe` | **Khuyên dùng.** Cài như phần mềm bình thường: có shortcut ở Desktop và Start Menu, gỡ được trong Settings. |
| `NewZen-Clone-<phiên bản>-Portable.exe` | Chạy ngay, không cần cài, ví dụ trên máy không có quyền cài phần mềm. Mỗi lần mở chậm hơn bản cài vài giây vì phải tự giải nén. |
| `SHA256SUMS.txt` | Mã kiểm tra SHA-256 của hai file trên. |

1. Tải `NewZen-Clone-Setup-<phiên bản>.exe` rồi mở file.
2. Nếu Windows hiện **“Windows protected your PC”**, bấm **More info** rồi **Run anyway** (xem ghi chú bên dưới).
3. Làm theo các bước của trình cài đặt: chọn cài cho riêng bạn hoặc cho mọi người dùng máy, chọn thư mục cài. Cài cho riêng bạn thì không cần quyền Administrator.
4. Mở **NewZen Clone** từ Desktop hoặc Start Menu.

> [!NOTE]
> Bản build chưa có chữ ký số (code signing), nên SmartScreen cảnh báo ở lần mở đầu tiên. Muốn chắc file tải về đúng là file đã phát hành, so mã SHA-256 của nó với `SHA256SUMS.txt` trên trang Release:
>
> ```powershell
> Get-FileHash .\NewZen-Clone-Setup-1.1.0.exe -Algorithm SHA256
> ```

**Yêu cầu:** Windows 10 hoặc 11, 64-bit. [Git](https://git-scm.com/download/win) là tuỳ chọn: có git thì mỗi project tải về có sẵn repo và commit đầu tiên. Nếu git chưa có tên và email người commit, chạy một lần `git config --global user.name "Tên"` và `git config --global user.email "email"`.

**Gỡ cài đặt:** vào **Settings → Apps → Installed apps**, chọn **NewZen Clone**, bấm **Uninstall**. Các project đã tải và phiên đăng nhập vẫn được giữ (xem [Dữ liệu được lưu ở đâu](#dữ-liệu-được-lưu-ở-đâu)).

**Bản mới:** mỗi lần mở, ứng dụng kiểm tra GitHub. Khi có bản phát hành mới, cửa sổ ứng dụng hiện thông báo **Đã có NewZen Clone x.y.z**; bấm **Tải bản mới** để mở trang tải. Ứng dụng không tự tải hay cài gì. Cài bản mới đè lên bản cũ là xong.

## Hướng dẫn sử dụng

### Bước 1. Kết nối tài khoản NewZenSite

<img src="docs/images/01-login.png" alt="Màn hình kết nối tài khoản NewZenSite" width="820">

Lần đầu mở, ứng dụng cần phiên đăng nhập NewZenSite của bạn. Ứng dụng không hỏi mật khẩu, vì trang đăng nhập của NewZenSite có captcha. Chọn một trong ba cách sau.

**Cách 1. Từ trình duyệt đang dùng (khuyên dùng)**

1. Bấm **Mở trang phiên & tự nhận**. Trình duyệt mặc định mở trang `https://apps.newzensite.com/api/auth/session`.
2. Trên trang đó nhấn `Ctrl+A` rồi `Ctrl+C`. Ứng dụng tự nhận phiên từ clipboard sau vài giây.
3. Nếu trang chỉ hiện `{}`, trình duyệt đó chưa đăng nhập. Vào dashboard NewZenSite, đăng nhập, rồi tải lại trang phiên.

Nếu bạn dùng NewZenSite trên một trình duyệt khác trình duyệt mặc định, mở link trang phiên ở trên bằng trình duyệt đó.

**Cách 2. Dán thủ công**

Mở mục **Hoặc dán nội dung trang / token thủ công**, dán nội dung trang phiên (hoặc chỉ token) rồi bấm **Dùng nội dung này**. Dùng cách này khi ứng dụng không tự nhận được từ clipboard.

**Cách 3. Cửa sổ đăng nhập riêng**

Chọn tab **Cửa sổ đăng nhập riêng** rồi bấm **Mở cửa sổ đăng nhập**. Một cửa sổ Chrome, Edge hoặc Cốc Cốc (trình duyệt đầu tiên tìm thấy theo thứ tự đó) mở trang đăng nhập NewZenSite, với hồ sơ trình duyệt riêng của công cụ, không đụng tới hồ sơ chính của bạn. Đăng nhập (kể cả captcha) rồi đóng cửa sổ đó. Từ đó trở đi, ứng dụng tự gia hạn phiên khi phiên cũ hết hạn.

Sau khi kết nối, tên tài khoản và hạn của phiên hiện ở góc trên bên phải. Bấm vào đó để **Đăng xuất**.

### Bước 2. Tìm project

<img src="docs/images/02-home.png" alt="Màn hình chính với ô nhập ID hoặc link project" width="820">

Nhập **ID** của project (ví dụ `1234`) hoặc dán **link bất kỳ trang nào của project** trên dashboard, ví dụ:

```text
https://apps.newzensite.com/organization-12/projects/1234/files
```

Rồi bấm **Xem project** hoặc nhấn `Enter`. Dán ID hoặc link vào ô là ứng dụng tự mở xem trước luôn. Ở màn hình chính, nhấn `/` để nhảy tới ô này.

### Bước 3. Xem trước và chọn nội dung

<img src="docs/images/03-preview.png" alt="Xem trước project: thống kê, chọn thư mục và nơi lưu" width="820">

Ứng dụng hiện:

- tên project, ID, tên miền, mã project và tổ chức. Nút **Dashboard** mở project trên web;
- số file, số thư mục, và số file theo từng loại: trang và component, CSS, JavaScript, ảnh, font, video và âm thanh, dữ liệu và cấu hình;
- **Chọn nội dung cần tải**: bỏ chọn những thư mục không cần, ví dụ `public` nếu nó toàn ảnh nặng. Lựa chọn này được lưu lại và dùng cho mọi lần cập nhật sau;
- **Xem cây thư mục**: duyệt toàn bộ cây file, có ô lọc theo tên.

### Bước 4. Chọn nơi lưu và tải về

Ô **Lưu vào** gợi ý sẵn một thư mục: thư mục cha bạn dùng lần trước (lần đầu là Desktop, hoặc thư mục người dùng nếu không tìm thấy Desktop), cộng tên project. Bấm **Chọn thư mục…** để chọn bằng hộp thoại của Windows:

- chọn một thư mục **trống** thì project nằm ngay trong thư mục đó;
- chọn một thư mục **đã có bản tải** của project này thì ứng dụng chuyển sang cập nhật;
- chọn thư mục khác thì project được tạo thành một thư mục con bên trong.

Dòng trạng thái dưới ô cho biết thư mục đó dùng được hay không. Ứng dụng không bao giờ ghi vào một thư mục đang chứa dữ liệu khác.

Trong **Tuỳ chọn nâng cao**:

| Tuỳ chọn | Ý nghĩa |
| --- | --- |
| **Tạo git repo và commit đầu tiên** | Bật sẵn khi máy có git. Để về sau xem lại mọi thay đổi bằng git. |
| **Số file tải song song** | Từ 1 đến 16, mặc định 6. Mạng chậm hoặc hay lỗi thì giảm xuống. |

Bấm **Tải về máy**.

<img src="docs/images/04-progress.png" alt="Đang tải: phần trăm, tốc độ, thời gian còn lại" width="820">

Trong lúc tải, ứng dụng hiện phần trăm, số file, dung lượng, tốc độ, thời gian còn lại và các file vừa tải xong. Tiến độ hiện cả trên biểu tượng ở taskbar.

- Bấm **Dừng** để dừng. Phần đã tải được giữ lại. Bấm **Tải tiếp** để chạy lại: công cụ tải lại toàn bộ để so sánh, giữ các file đã tải xong và ghi thêm các file còn thiếu.
- Nếu một số file tải lỗi (thường do mạng chập chờn), tiêu đề báo **Xong, N file lỗi** kèm danh sách các file đó. Bấm **Thử lại các file lỗi** để tải lại chúng.
- Nếu bạn đóng cửa sổ khi đang tải, ứng dụng hỏi lại trước khi dừng.
- Mỗi file được ghi qua một file tạm rồi mới thay vào chỗ, nên dừng giữa chừng không để lại file hỏng.

<img src="docs/images/05-done.png" alt="Tải xong: tóm tắt kết quả và commit git" width="820">

Tải xong, ứng dụng tóm tắt số file, dung lượng, thời gian và commit git vừa tạo. **Mở thư mục** mở project trong File Explorer, **Copy đường dẫn** chép đường dẫn thư mục, **Tải project khác** quay lại ô tìm kiếm. Nếu lúc đó cửa sổ đang ở nền, Windows hiện thông báo.

## Cập nhật project đã tải

<img src="docs/images/06-recent.png" alt="Danh sách đã tải gần đây" width="820">

Danh sách **Đã tải gần đây** ở bên phải giữ 12 project gần nhất. Mỗi dòng có ba nút: **Cập nhật**, **Mở thư mục** và **Bỏ khỏi danh sách**. Nút cuối chỉ bỏ project khỏi danh sách, không xoá file nào.

Bạn cũng có thể nhập lại ID hoặc link của project. Ứng dụng nhận ra thư mục đã tải, và nút **Tải về máy** đổi thành **Cập nhật**.

**Xem trước thay đổi** so sánh với bản trên web và cho biết những file **sẽ** được tải mới, cập nhật hoặc xoá, mà chưa ghi gì vào máy. Kết quả có dòng “Chưa thay đổi gì ở máy”. Bấm **Áp dụng thay đổi** để thực hiện. Nếu lượt xem trước bị dừng hoặc lỗi, bấm **Xem trước lại**.

<img src="docs/images/07-dry-run.png" alt="Xem trước thay đổi trước khi cập nhật" width="820">

<img src="docs/images/08-updated.png" alt="Kết quả sau khi cập nhật" width="820">

### Cập nhật xử lý từng file thế nào

Mỗi lần đồng bộ, công cụ ghi lại mã băm SHA-256 của từng file. Lần cập nhật sau, nó so sánh ba bản: bản trên web, bản ở máy, và bản của lần đồng bộ trước.

| Tình huống | Kết quả |
| --- | --- |
| File mới trên web | Tải về |
| Chỉ web đổi | Cập nhật file ở máy |
| Chỉ bạn sửa ở máy, hoặc bạn đã xoá file | Giữ nguyên bản của bạn. Khi bật **Lấy bản web…** (hoặc `--force`), file bạn đã xoá được tải lại. |
| Cả hai bên cùng đổi | **Xung đột.** Giữ bản của bạn. Bản web được lưu vào `.newzen/conflicts/`, cùng đường dẫn, để bạn tự gộp. |
| Web xoá file | Xoá ở máy nếu bạn chưa sửa file đó. Đã sửa thì giữ lại; khi bật **Lấy bản web…** (hoặc `--force`), file vẫn bị xoá, sau khi được sao lưu vào `.newzen/backup/`. |

Khi bạn đã gộp xong một xung đột (sửa file đó, hoặc xoá bản web trong `.newzen/conflicts/`), lần cập nhật sau ghi nhận là **Đã gộp xong**. Chỉ đổi kiểu xuống dòng (ví dụ git đổi LF thành CRLF) không được tính là đã gộp.

Khi cập nhật, **Tuỳ chọn nâng cao** có thêm:

| Tuỳ chọn | Ý nghĩa |
| --- | --- |
| **Commit các file vừa cập nhật** | Commit đúng những file vừa kéo về, không đụng tới file bạn đang sửa dở. |
| **Lấy bản web cho các xung đột chưa gộp** | Những file đang xung đột mà bạn chưa gộp sẽ lấy bản web. Ngoài ra, file bạn đã xoá ở máy được tải lại, và file web đã xoá cũng bị xoá ở máy dù bạn đã sửa. Bản ở máy được sao lưu trước vào `.newzen/backup/<thời điểm>/`. Xung đột bạn đã gộp xong thì không bị ghi đè. |
| **Cho phép xoá hàng loạt khi web đã xoá quá nửa số file** | Xem chốt an toàn bên dưới. |

> [!IMPORTANT]
> **Chốt an toàn chống xoá nhầm.** Nếu web trả về danh sách file rỗng, công cụ dừng lại. Nếu lần cập nhật sẽ xoá hơn một nửa số file đang theo dõi (và nhiều hơn 10 file), công cụ vẫn cập nhật các file khác nhưng không xoá file nào, và báo số file đã biến mất khỏi web. Thường đó là dấu hiệu API hoặc phiên đăng nhập có vấn đề. Chỉ bật **Cho phép xoá hàng loạt** (dòng lệnh: `--allow-mass-delete`) khi bạn chắc chắn project trên web thật sự đã bị xoá bớt.

### Thư mục `.newzen` trong project

| Đường dẫn | Nội dung |
| --- | --- |
| `.newzen/project.json` | ID và tên project, bộ lọc đã chọn khi tải lần đầu |
| `.newzen/manifest.json` | Mã băm của từng file ở lần đồng bộ trước, là cơ sở để so sánh ba bản |
| `.newzen/conflicts/` | Bản web của những file đang xung đột |
| `.newzen/backup/` | Bản ở máy được sao lưu trước khi bị ghi đè hoặc bị xoá |
| `.newzen/tmp/` | File tạm trong lúc tải |

`.newzen/` được loại khỏi git qua `.git/info/exclude`, nên không cần sửa `.gitignore` của project. Đừng xoá thư mục này nếu còn muốn cập nhật project.

## Dùng bằng dòng lệnh

Ứng dụng và dòng lệnh dùng chung lõi, chung phiên đăng nhập và chung danh sách đã tải. Dòng lệnh cần [Node.js](https://nodejs.org) 18.17 trở lên và không dùng thư viện ngoài nào.

```powershell
git clone https://github.com/Nhat12072002/clone-web-newzen.git
cd clone-web-newzen
npm link            # tạo lệnh newzen; hoặc gọi thẳng: node bin/newzen.mjs
```

```powershell
newzen login                    # lấy phiên đăng nhập từ trình duyệt
newzen clone 1234               # tải project 1234 vào thư mục mới trong thư mục hiện tại
newzen pull .\lumen-studio      # kéo thay đổi mới về bản đã tải
```

| Lệnh | Việc làm |
| --- | --- |
| `newzen` hoặc `newzen start` | Chế độ hỏi-đáp: hỏi ID, tải về, rồi hỏi ID tiếp theo |
| `newzen ui` | Mở giao diện của ứng dụng trong trình duyệt |
| `newzen login` | Lấy phiên từ trình duyệt bạn đang dùng (`Ctrl+A`, `Ctrl+C` trên trang phiên) |
| `newzen login --paste` | Dán token hoặc nội dung trang phiên vào terminal |
| `newzen login --auto` | Đăng nhập trong cửa sổ trình duyệt riêng; về sau tự gia hạn phiên |
| `newzen clone <project> [thư-mục]` | Tải toàn bộ project về máy |
| `newzen pull [thư-mục]` | Kéo thay đổi mới trên web về bản đã tải |
| `newzen ls <project>` | Xem cây thư mục trên web, không tải gì |
| `newzen whoami` | Xem đang đăng nhập bằng tài khoản nào |
| `newzen logout [--all]` | Xoá token đã lưu; `--all` xoá cả hồ sơ trình duyệt riêng |

`<project>` là link bất kỳ trang nào của project trên dashboard, hoặc chỉ ID.

| Tuỳ chọn | Ý nghĩa |
| --- | --- |
| `--include <glob>` | Chỉ lấy file khớp mẫu. Dùng nhiều lần được, ví dụ `--include "pages/**" --include "components/**"` |
| `--exclude <glob>` | Bỏ qua file khớp mẫu, ví dụ `--exclude public --exclude "*.mp4"` |
| `-j, --concurrency N` | Số file tải song song, mặc định 6, tối đa 16 |
| `-f, --force` | clone: cho phép ghi vào thư mục đã có dữ liệu (phải ghi rõ thư mục). pull: lấy bản web cho các xung đột chưa gộp, tải lại file bạn đã xoá ở máy và xoá file web đã xoá dù bạn đã sửa; bản ở máy được sao lưu vào `.newzen/backup/` trước |
| `--allow-mass-delete` | pull: cho phép xoá hàng loạt khi web xoá quá nửa số file hoặc trả về danh sách rỗng |
| `-n, --dry-run` | pull: chỉ báo sẽ thay đổi gì, không ghi file |
| `--no-git` | clone: không tạo git repo |
| `--commit` | pull: commit đúng các file vừa kéo về |
| `--no-open` | login, ui: không tự mở trình duyệt |
| `--browser <tên>` | login --auto, ui: `chrome`, `edge`, `coccoc` hoặc đường dẫn file chạy của trình duyệt |
| `--fresh` | login --auto: bỏ phiên cũ, đăng nhập lại từ đầu |
| `--port <số>` | ui: dùng cổng cố định thay vì cổng tự chọn |
| `--background` | ui: chạy nền rồi trả lại terminal; tự tắt khi đóng trang giao diện |
| `--token <token>` | Dùng token này thay cho token đã lưu (hoặc đặt biến môi trường `NEWZEN_TOKEN`) |
| `--json`, `--depth N` | ls: in danh sách gốc dạng JSON, hoặc chỉ mở cây tới độ sâu N |
| `--debug` | In chi tiết từng request để gỡ lỗi |

Mẫu glob không phân biệt hoa thường: `*` khớp trong một cấp thư mục, `**` khớp mọi cấp, `/` ở đầu neo mẫu vào thư mục gốc của project. Mẫu không có `/` khớp ở mọi cấp: `public` là mọi thư mục `public`, `*.png` là mọi file PNG. Bộ lọc dùng khi clone được lưu lại và `pull` dùng lại.

Chạy từ mã nguồn mà không cài ứng dụng, bạn cũng có thể double-click **`NewZen Clone.cmd`** để mở giao diện trong trình duyệt (cần Node.js). Cửa sổ dòng lệnh tự đóng ngay, và công cụ tự tắt khi bạn đóng trang.

## Dữ liệu được lưu ở đâu

| Vị trí | Nội dung |
| --- | --- |
| `%USERPROFILE%\.newzen-clone\auth.json` | Token đăng nhập, và cookie phiên nếu dùng cửa sổ đăng nhập riêng |
| `%USERPROFILE%\.newzen-clone\config.json` | Thư mục lưu lần trước và danh sách đã tải gần đây. Không chứa thông tin đăng nhập. |
| `%USERPROFILE%\.newzen-clone\browser-profile\` | Hồ sơ trình duyệt riêng, chỉ có khi dùng cửa sổ đăng nhập riêng |
| `%APPDATA%\NewZen Clone\` | Kích thước và vị trí cửa sổ, bộ nhớ đệm của ứng dụng |

> [!WARNING]
> `auth.json` là chìa khoá tạm thời vào tài khoản NewZenSite của bạn. Đừng gửi file này cho ai. **Đăng xuất** trong ứng dụng (hoặc `newzen logout`) xoá nó.

Gỡ ứng dụng không xoá thư mục `%USERPROFILE%\.newzen-clone`, vì dòng lệnh cũng dùng nó, và cũng không xoá `%APPDATA%\NewZen Clone`. Muốn xoá hết dữ liệu của công cụ, sau khi gỡ hãy xoá bằng tay cả hai thư mục đó.

## Bảo mật và quyền riêng tư

- **Chỉ đọc.** Công cụ chỉ gửi request GET tới NewZenSite. Nó không sửa, xoá hay upload gì lên web.
- **Token chỉ nằm trên máy bạn** và chỉ được gửi tới `api.newzensite.com` qua HTTPS. Khi API chuyển hướng sang tên miền khác, hoặc khi tải file công khai từ CDN, token không được gửi kèm.
- **Clipboard chỉ được đọc trong lúc chờ đăng nhập** (tối đa 10 phút), và công cụ chỉ nhận nội dung có đúng dạng JSON của trang phiên. Những thứ khác bạn copy lúc đó bị bỏ qua và không được gửi đi đâu.
- **Giao diện chạy hoàn toàn trên máy bạn.** Ứng dụng chạy một server nhỏ chỉ nghe trên `127.0.0.1`, với một khoá ngẫu nhiên tạo mới mỗi lần mở, nên trang web khác và máy khác không gọi được nó. Cửa sổ ứng dụng chỉ hiển thị trang của chính nó; link ngoài mở bằng trình duyệt mặc định.
- **Đường dẫn từ web được kiểm tra trước khi ghi.** Công cụ từ chối đường dẫn tuyệt đối, đường dẫn có `..`, và mọi thứ nằm trong `.git/` hoặc `.newzen/`. Nhờ vậy dữ liệu từ web không thể ghi ra ngoài thư mục project hay cài git hook.
- **Ảnh và file nhị phân được kiểm tra định dạng** (magic bytes), nên một trang báo lỗi không bao giờ bị lưu thành file ảnh.
- **Kiểm tra bản mới** chỉ là một request tới `api.github.com` mỗi lần mở; ứng dụng không tự tải hay cài gì. Đặt biến môi trường `NEWZEN_NO_UPDATE_CHECK=1` để tắt.

## Xử lý sự cố

| Hiện tượng | Cách xử lý |
| --- | --- |
| Windows báo “Windows protected your PC” | Bấm **More info** rồi **Run anyway**. Xem [ghi chú về chữ ký số](#cài-đặt). |
| Mở ứng dụng lần nữa nhưng không thấy cửa sổ mới | Ứng dụng chỉ chạy một bản. Mở lại sẽ đưa cửa sổ đang mở lên trước. |
| Báo phiên đăng nhập đã hết hạn, hoặc lỗi 401 | Ứng dụng tự quay về màn hình kết nối. Lấy lại phiên như [bước 1](#bước-1-kết-nối-tài-khoản-newzensite), rồi bấm **Tải tiếp** (hoặc **Xem trước lại**) để làm tiếp. Dòng lệnh: chạy `newzen login`. |
| Trang phiên chỉ hiện `{}` | Trình duyệt đó chưa đăng nhập NewZenSite. Đăng nhập dashboard rồi tải lại trang phiên, hoặc mở trang phiên trên trình duyệt bạn đang dùng NewZenSite. |
| Đã nhấn `Ctrl+C` nhưng ứng dụng không tự nhận | Dùng **Hoặc dán nội dung trang / token thủ công**. |
| Cửa sổ đăng nhập riêng không mở được | Cần Chrome, Edge hoặc Cốc Cốc. Một số máy công ty chặn cách này; khi đó dùng cách 1. |
| Một vài file tải lỗi | Bấm **Thử lại các file lỗi** ngay trên kết quả, hoặc bấm **Cập nhật** lúc khác. |
| Cập nhật báo “Web trả về danh sách file rỗng”, hoặc “… file đã biến mất khỏi web — không xoá ở máy cho an toàn” | Đây là [chốt an toàn chống xoá nhầm](#cập-nhật-project-đã-tải). Kiểm tra project trên web. Nếu đúng là web đã xoá các file đó: bấm **Xem project**, mở **Tuỳ chọn nâng cao**, đánh dấu **Cho phép xoá hàng loạt…**, rồi bấm **Cập nhật**. Dòng lệnh: thêm `--allow-mass-delete`. |
| Không có commit git | Nếu máy chưa cài git lúc tải, ứng dụng bỏ qua bước git (trong **Tuỳ chọn nâng cao**, mục **Tạo git repo và commit đầu tiên** ghi “Máy chưa cài git — bước này sẽ được bỏ qua.”), nên kết quả không có dòng `git:`. Cài [Git for Windows](https://git-scm.com/download/win), đóng rồi mở lại ứng dụng (dòng lệnh: mở terminal mới), rồi tải lại project vào một thư mục mới. Các trường hợp khác: dòng `git:` trong kết quả ghi lý do. Nếu git chưa có tên/email người commit, chạy `git config --global user.name "Tên"` và `git config --global user.email "email"`, rồi bấm **Cập nhật** (dòng lệnh: `newzen pull`), commit đầu tiên sẽ được tạo. |
| Cần xem chi tiết từng request | Dùng dòng lệnh với `--debug`. |

## Dành cho nhà phát triển

### Chạy từ mã nguồn

Cần [Node.js](https://nodejs.org) 22.12 trở lên (yêu cầu của Electron 45) và git.

```powershell
git clone https://github.com/Nhat12072002/clone-web-newzen.git
cd clone-web-newzen
npm install         # cài Electron và electron-builder
npm run app         # mở ứng dụng desktop từ mã nguồn
```

| Lệnh | Việc làm |
| --- | --- |
| `npm run app` | Mở ứng dụng desktop (Electron) từ mã nguồn |
| `npm run ui` | Mở giao diện trong trình duyệt (`newzen ui`) |
| `npm test` | Chạy bộ test |
| `npm run icons` | Vẽ lại `build/icon.png` và `desktop/icon.png` từ `build/icon.svg` |
| `npm run dist` | Build bộ cài NSIS và bản portable vào `dist/` |
| `npm run dist:dir` | Build bản chưa đóng gói vào `dist/win-unpacked/` để thử nhanh |

Bộ test dùng `node:test`, một server HTTP giả lập API NewZenSite và các thư mục tạm, nên không cần mạng hay tài khoản thật. Các biến môi trường `NEWZEN_API_URL`, `NEWZEN_APP_URL` và `NEWZEN_HOME` đổi địa chỉ server và nơi lưu dữ liệu; bộ test dùng chúng để chạy với server giả.

### Kiến trúc

```mermaid
flowchart LR
  subgraph desktop["Ứng dụng NewZen Clone - Electron"]
    W["Cửa sổ<br/>ui/"] -->|"HTTP + SSE trên 127.0.0.1<br/>khoá ngẫu nhiên mỗi lần mở"| S["Server cục bộ<br/>src/server.mjs"]
    W -.->|"preload: chọn thư mục, tiến độ,<br/>thông báo, bản mới"| M["Tiến trình chính<br/>desktop/main.mjs"]
  end
  S --> C["Lõi dùng chung<br/>service · sync · api · git"]
  CLI["Dòng lệnh<br/>bin/newzen.mjs, src/cli-main.mjs"] --> C
  C -->|"GET + Bearer token"| API[("api.newzensite.com")]
  C --> D[("Thư mục project<br/>và .newzen/")]
```

Giao diện là HTML, CSS và JavaScript thuần, không framework. Cùng một trang chạy được trong cửa sổ ứng dụng và trong trình duyệt (`newzen ui`). Trong cửa sổ ứng dụng, trang được thêm vài khả năng qua `desktop/preload.cjs`: hộp chọn thư mục của Windows, tiến độ trên taskbar, thông báo khi tải xong và kiểm tra bản mới.

```text
bin/newzen.mjs           lệnh newzen: kiểm tra phiên bản Node.js rồi nạp src/cli-main.mjs
desktop/                 ứng dụng Electron: main.mjs, preload.cjs, icon
src/                     lõi dùng chung: API, đồng bộ, git, server giao diện
ui/                      giao diện: index.html, app.js, app.css
test/                    bộ test node:test và server giả lập API
build/                   icon gốc cho bộ cài
scripts/make-icons.mjs   vẽ icon PNG từ SVG
.github/workflows/       kiểm thử (CI) và phát hành
```

### API NewZenSite được dùng

Công cụ gọi đúng các API mà trang Files của dashboard đang dùng, trên `https://api.newzensite.com`, với token trong header `Authorization: Bearer …`:

| API | Dùng để |
| --- | --- |
| `GET /api/v1/web_portal/project/project-path?id=10&project_id=…` | Lấy danh sách mọi file của project |
| `GET /api/v1/web_portal/project/project-path/read-file?project_id=…&path_file=…` | Đọc nội dung một file |
| `GET /api/v1/web_portal/project/project-media/get-public-asset?project_id=…&path=…` | Tải ảnh và file nhị phân |
| `GET /api/v1/web_portal/project/site/view?id=…` | Lấy tên, mã và tên miền của project |
| `GET /api/v1/web_portal/user/site/me` | Lấy tên tài khoản đang đăng nhập |

Token là `session.user.token` của phiên đăng nhập dashboard (`https://apps.newzensite.com/api/auth/session`).

### Nhánh và commit

Repo theo mô hình [Git Flow](https://nvie.com/posts/a-successful-git-branching-model/):

| Nhánh | Dùng cho |
| --- | --- |
| `main` | Mã đã phát hành. Mỗi bản phát hành là một merge commit có tag `vX.Y.Z`. |
| `develop` | Nơi gộp các thay đổi cho bản kế tiếp. |
| `feature/<tên>` | Tính năng mới, hoặc một bộ test mới. Tách từ `develop`, gộp lại vào `develop` bằng `git merge --no-ff`. |
| `fix/<tên>` | Sửa lỗi chưa phát hành. Tách từ `develop`. |
| `docs/<tên>`, `chore/<tên>` | Tài liệu; cấu hình, CI và việc lặt vặt. Tách từ `develop`. |
| `release/X.Y.Z` | Chuẩn bị phát hành: tăng phiên bản, ghi CHANGELOG. Gộp vào `main`, gắn tag, rồi gộp ngược về `develop`. |
| `hotfix/X.Y.Z` | Sửa gấp bản đã phát hành. Tách từ `main`, gộp vào cả `main` và `develop`. |

Các nhánh đã gộp được giữ lại trên GitHub để tra lịch sử. Thay đổi mà người dùng thấy được ghi vào mục **[Unreleased]** của [`CHANGELOG.md`](CHANGELOG.md).

CI chạy bộ test mỗi khi có commit mới trên `main` hoặc `develop`, và trên mọi pull request. Commit message theo [Conventional Commits](https://www.conventionalcommits.org/vi/v1.0.0/), ví dụ `feat(ui): …`, `fix(sync): …`, `docs(readme): …`.

### Phát hành bản mới

1. Tách nhánh phát hành từ `develop` và tăng phiên bản. Rồi ghi bản mới vào `CHANGELOG.md`: thêm tiêu đề `## [1.2.0] - <ngày>` ngay dưới `## [Unreleased]` (các mục đang có thuộc về bản mới, `[Unreleased]` còn trống), đổi link `[Unreleased]` thành `https://github.com/Nhat12072002/clone-web-newzen/compare/v1.2.0...develop` và thêm link `[1.2.0]: https://github.com/Nhat12072002/clone-web-newzen/releases/tag/v1.2.0`. Mỗi bước một commit:

   ```powershell
   git switch -c release/1.2.0 develop
   npm version 1.2.0 --no-git-tag-version   # sửa package.json và package-lock.json
   git commit -am "chore(release): bump the version to 1.2.0"
   # ghi bản mới vào CHANGELOG.md như trên, rồi:
   git commit -am "docs(changelog): record the 1.2.0 release"
   ```

2. Gộp vào `main`, gắn tag trùng phiên bản, gộp ngược về `develop`, rồi đẩy lên:

   ```powershell
   git switch main
   git merge --no-ff release/1.2.0
   git tag -a v1.2.0
   git switch develop
   git merge --no-ff release/1.2.0
   git push origin main develop release/1.2.0 v1.2.0
   ```

   `git tag -a` mở trình soạn thảo để viết message của tag: dòng đầu `NewZen Clone 1.2.0`, một dòng trống, rồi một đoạn tóm tắt bằng tiếng Anh, mỗi dòng không quá 72 ký tự, kết thúc bằng `See CHANGELOG.md.`

3. Workflow **Release** trên GitHub Actions kiểm tra tag khớp `version` trong `package.json`, chạy bộ test, build bộ cài và bản portable, tính mã SHA-256, rồi tạo GitHub Release. Ứng dụng đã cài sẽ báo có bản mới ở lần mở kế tiếp.

## Lưu ý

NewZen Clone là công cụ độc lập, không phải sản phẩm chính thức của NewZenSite. Công cụ dùng chính phiên đăng nhập của bạn, nên chỉ đọc được những project mà tài khoản của bạn xem được trên dashboard. Chỉ dùng với project bạn được phép sao chép.

Bản quyền © 2026 Nhat12072002. Dự án chưa kèm giấy phép mã nguồn mở.
