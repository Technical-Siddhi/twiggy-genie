import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RefreshCw, RotateCcw } from "lucide-react";

interface ErrorBoundaryProps {
  children: ReactNode;
  title?: string;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/**
 * Prevents uncaught rendering errors from collapsing Twiggy Genie into a blank screen.
 * Surfaces a clear, user-friendly recovery UI with Retry & Reload actions.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, errorMessage: "" };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || "An unexpected interface error occurred.",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Twiggy Genie UI error boundary caught:", error, info.componentStack);
  }

  private handleReset = () => {
    this.setState({ hasError: false, errorMessage: "" });
    this.props.onReset?.();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        className="flex min-h-[320px] w-full flex-col items-center justify-center bg-[#FAF7F2] px-6 py-12 text-center"
      >
        <div className="max-w-md rounded-2xl border border-[#E7E0D6] bg-white p-6 shadow-sm">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-red-50 text-[#B91C1C]">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <h2 className="font-display text-xl font-bold text-[#1C1917]">
            {this.props.title ?? "Something went wrong"}
          </h2>
          <p className="mt-1.5 text-xs leading-relaxed text-[#57534E]">
            Twiggy Genie hit an unexpected display error, so this panel was safely paused
            instead of showing a blank screen.
          </p>
          {this.state.errorMessage && (
            <div className="mt-3 rounded-lg bg-[#FAF7F2] px-3 py-2 font-mono text-[11px] text-[#78716C] break-words">
              {this.state.errorMessage}
            </div>
          )}
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={this.handleReset}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#E85D04] px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-[#C2410C]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Try again
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#E7E0D6] bg-white px-4 py-2 text-xs font-medium text-[#44403C] hover:bg-[#F3EDE4]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Reload app
            </button>
          </div>
        </div>
      </div>
    );
  }
}
