import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { root, basePath } from "./api.js";
import { Workbench } from "./workbench.js";
import { Reader } from "./share.js";
import "./style.css";
import "./workspace.css";
import "./messages.css";
import "./panels.css";
import "./share.css";

const sharePage = /^\/s\/([^/]+)$/.exec(window.location.pathname.slice(basePath.length));
createRoot(root).render(<StrictMode>{sharePage ? <Reader id={sharePage[1]} /> : <Workbench />}</StrictMode>);
