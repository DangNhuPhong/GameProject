import { Link } from "react-router-dom";
import notFoundImage from "../assets/not-found.webp";
import "./NotFound.css";

export default function NotFound() {
  return (
    <main className="not-found" lang="vi">
      <img
        className="not-found__image"
        src={notFoundImage}
        alt="Các đầu bếp của OverNấuĂn cầm bảng gỗ ghi số 404."
        width="1672"
        height="941"
      />
      <div className="not-found__content">
        <h1>Không tìm thấy trang</h1>
        <Link className="not-found__home" to="/">
          Về trang chủ
        </Link>
      </div>
    </main>
  );
}
