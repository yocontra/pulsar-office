import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/office.css";
import { OfficeApp } from "./ui/OfficeApp.tsx";

const rootEl = document.getElementById("root");
if (rootEl) {
	createRoot(rootEl).render(
		<StrictMode>
			<OfficeApp />
		</StrictMode>,
	);
}
