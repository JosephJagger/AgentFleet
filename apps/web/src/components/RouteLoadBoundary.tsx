import { Component, type ReactNode } from "react";
import { t } from "../i18n";

export class RouteLoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return <section className="wide-view" role="alert">
      <p>{t("读取失败")}</p>
      <button type="button" className="button button--quiet" onClick={() => window.location.reload()}>{t("立即刷新")}</button>
    </section>;
  }
}
