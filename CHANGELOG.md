# Nhật ký thay đổi

Mọi thay đổi đáng chú ý của NewZen Clone được ghi ở đây. Định dạng theo [Keep a Changelog](https://keepachangelog.com/vi/1.1.0/), số phiên bản theo [Semantic Versioning](https://semver.org/lang/vi/).

## [Unreleased]

## [1.1.0] - 2026-12-17

Bản phát hành công khai đầu tiên.

### Thêm

- Ứng dụng desktop cho Windows, xây trên Electron. Có bộ cài (NSIS) và bản portable, chạy trong một cửa sổ riêng, không cần Node.js hay cửa sổ dòng lệnh chạy kèm.
- Hộp chọn thư mục của Windows, tiến độ trên thanh taskbar, và thông báo khi tải xong lúc cửa sổ đang ở nền.
- Hỏi lại trước khi thoát nếu đang tải dở. Ứng dụng nhớ kích thước và vị trí cửa sổ, và chỉ chạy một bản: mở lại thì cửa sổ đang có được đưa lên trước.
- Thông báo ngay trong cửa sổ khi GitHub có bản phát hành mới, kèm nút “Tải bản mới” mở trang tải. Ứng dụng không tự tải hay cài gì.
- Giao diện mới:
  - kết nối tài khoản bằng ba cách;
  - xem trước project: số file theo loại, chọn thư mục cần tải, cây thư mục có ô lọc;
  - theo dõi tiến độ trực tiếp;
  - danh sách đã tải gần đây;
  - xem trước thay đổi trước khi cập nhật;
  - thử lại các file tải lỗi bằng một nút (lượt này là một lần cập nhật, nên cũng kéo về các thay đổi mới trên web).
- `newzen ui --background`: chạy giao diện ở chế độ nền và trả lại terminal ngay.
- `NewZen Clone.cmd`: double-click để mở giao diện trong trình duyệt khi chạy từ mã nguồn (cần Node.js).
- Kiểm thử tự động trên GitHub Actions (Windows, Node.js 18 đến 24), và quy trình phát hành tự động khi đẩy tag.

### Thay đổi

- Khi cập nhật, xung đột đã gộp xong không bị `--force` ghi đè nữa. `--force` vẫn lấy bản web cho các xung đột chưa gộp, tải lại file bạn đã xoá ở máy, và xoá file web đã xoá dù bạn đã sửa; bản ở máy luôn được sao lưu vào `.newzen/backup/` trước.
- Git đổi kiểu xuống dòng (LF thành CRLF) của một file đang xung đột không còn được tính là đã gộp.
- Khi web trả về danh sách rỗng, khi web xoá quá nửa số file, hay khi phiên đăng nhập hết hạn, thông báo chỉ đúng cách làm tiếp ở nơi bạn đang dùng: nút trong ứng dụng, hoặc lệnh ở dòng lệnh.
- Khi thư mục người dùng không có Desktop, chế độ hỏi-đáp gợi ý lưu project vào Desktop nằm trong OneDrive, nếu không có thì vào thư mục người dùng, thay vì thư mục hiện tại.

### Sửa

- Một lượt tải bị dừng giữa chừng, khi được tải tiếp (`newzen pull`), giờ tạo commit git đầu tiên như một lượt tải trọn vẹn, kể cả khi vẫn còn vài file lỗi.
- `newzen login --auto` chạy được trên Node.js 18 và 20. Trước đây nó cần Node.js 22.
- Chạy `newzen` bằng một bản Node.js quá cũ giờ báo rõ cần Node.js 18.17 trở lên, thay vì báo lỗi cú pháp.
- Đường dẫn chứa ký tự điều khiển hướng chữ U+061C bị từ chối như các ký tự cùng loại. Hai file trên web có tên chỉ khác dạng Unicode (NFC/NFD) được báo là bỏ qua, thay vì một file biến mất không lời giải thích. Mẫu `--include`/`--exclude` gõ ở dạng NFD vẫn khớp.
- Một thư mục `.git`, một repo bare hay thư mục con của chúng không còn bị nhận nhầm là thư mục gốc của một repo.
- Dừng một lượt tải (`Ctrl+C`) trong lúc công cụ đang chờ để thử lại giờ có tác dụng ngay, thay vì sau tối đa 30 giây.
- Khi API trả về mã 200 nhưng nội dung báo lỗi 401, công cụ gia hạn phiên đăng nhập rồi thử lại, như với lỗi HTTP 401.

### Bảo mật

- Đăng nhập bằng cửa sổ riêng (`newzen login --auto`) đọc phiên đăng nhập qua một kênh riêng nối thẳng với trình duyệt (pipe). Trước đây, trong lúc đọc phiên, trình duyệt mở một cổng DevTools trên máy, và chương trình khác trên máy có thể đọc được phiên qua cổng đó.

## 1.0.0

Bản dòng lệnh dùng nội bộ, không phát hành: `newzen login`, `clone`, `pull`, `ls`, `whoami`, `logout` và chế độ hỏi-đáp.

[Unreleased]: https://github.com/Nhat12072002/clone-web-newzen/compare/v1.1.0...develop
[1.1.0]: https://github.com/Nhat12072002/clone-web-newzen/releases/tag/v1.1.0
