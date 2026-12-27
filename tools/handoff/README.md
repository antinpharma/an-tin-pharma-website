# Công cụ bàn giao nhánh `dev` (Windows)

Bộ script 1-click dùng khi bạn thay phiên làm việc giữa **Antigravity App (laptop Windows)** và **Antigravity Web** trên repo `antinpharma/an-tin-pharma-website`.

## Các file trong thư mục này

- **`push-dev.bat`**: Bấm đúp khi muốn **đẩy code đang làm dở từ laptop lên nhánh `dev`** (dùng được ngay cả khi Antigravity App vừa hết sạch usage).
  - Tự chặn nếu bạn đang ở nhánh `main` / `master` (không bao giờ đẩy nhầm lên website thật `antinpharma.vn`).
  - Tự chặn các file bí mật (`.env`, `.dev.vars`, `gha-creds-*.json`, `*.pem`, `*.key`, ...).
  - Cho phép nhập ghi chú bàn giao ngắn (hoặc bấm `Enter` để dùng mốc thời gian mặc định).
- **`pull-dev.bat`**: Bấm đúp khi quay lại laptop để **kéo code mới nhất từ nhánh `dev` trên GitHub về máy**.
  - Tự dừng nếu máy đang có file sửa dở chưa commit để tránh mất dữ liệu.
  - Tự tạo nhánh local `dev` theo `origin/dev` nếu lần đầu chạy trên máy.
  - Tự in 5 commit gần nhất (và nội dung `HANDOFF.md` nếu có) để bạn thấy ngay bản Web vừa làm gì.
- **`handoff.ps1`**: Script PowerShell 5.1 lõi đứng sau 2 file `.bat` trên (không cần tự sửa).

## Mẹo tạo nút bấm nhanh ngoài Desktop

Chuột phải vào `push-dev.bat` (và `pull-dev.bat`) → **Send to → Desktop (create shortcut)** để bấm đúp ngay ngoài màn hình chính khi đổi ca.

## Lưu ý bảo mật

Repo `antinpharma/an-tin-pharma-website` đang ở chế độ **Public**. Không ghi mật khẩu, API key, token hay thông tin nhạy cảm vào ghi chú commit hoặc `HANDOFF.md`.
