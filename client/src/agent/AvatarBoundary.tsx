import { logError } from "@/lib/log";
import React, { Component, Suspense } from "react";

interface Props {
  children: React.ReactNode;
}

interface State {
  failed: boolean;
}

/** Keeps a failed 3D avatar download or render from taking down the page around it. */
export class AvatarBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    logError("AvatarBoundary", error);
  }

  render() {
    if (this.state.failed) return null;
    return <Suspense fallback={null}>{this.props.children}</Suspense>;
  }
}
