import React, { useState } from "react";
import { PathfinderLogo } from "@/components/common/PathfinderLogo";
import { TabId } from "./DashboardHeader";
import { ComplianceModal } from "./ComplianceModals";

interface FooterProps {
  onNavigateTab: (tab: TabId) => void;
}

export const Footer: React.FC<FooterProps> = ({ onNavigateTab }) => {
  const currentYear = new Date().getFullYear();
  const [modalType, setModalType] = useState<"privacy" | "terms">("privacy");
  const [isModalOpen, setIsModalOpen] = useState(false);

  const openCompliance = (type: "privacy" | "terms") => {
    setModalType(type);
    setIsModalOpen(true);
  };

  const scrollToTop = () => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <footer className="relative z-10 mt-12 border-t border-white/[0.08] bg-black/90 text-[#A1A1AA]">
      <div className="mx-auto w-full max-w-[1760px] px-4 pt-14 pb-28 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 gap-10 md:grid-cols-3">
          {/* Column 1: Brand & Honest Attribution */}
          <div className="space-y-4" data-dataset-credit="synthetic-972">
            <div className="flex items-center gap-3">
              <PathfinderLogo size={30} variant="monochrome" />
              <span className="text-base font-semibold tracking-[-0.025em] text-[#FAFAFA]">
                Pathfinder
              </span>
              <span className="rounded border border-white/[0.1] bg-[#121216] px-1.5 py-0.5 font-mono text-[10px] text-[#A1A1AA] tabular-nums">
                2.0
              </span>
            </div>
            <p className="text-xs leading-relaxed text-[#A1A1AA]">
              Dataset: 972-record synthetic placement dataset, generated to demonstrate the pipeline. Not real placement records.
            </p>
          </div>

          {/* Column 2: 6 Active Workspace Slides */}
          <div>
            <h3 className="mb-4 text-xs font-semibold text-[#FAFAFA]">Workspace slides</h3>
            <ul className="grid grid-cols-2 gap-x-6 gap-y-3 text-xs">
              <li>
                <button
                  type="button"
                  onClick={() => {
                    onNavigateTab("overview");
                    scrollToTop();
                  }}
                  className="text-left text-[#A1A1AA] transition-colors hover:text-[#FAFAFA]"
                >
                  01 Overview
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => {
                    onNavigateTab("resume");
                    scrollToTop();
                  }}
                  className="text-left text-[#A1A1AA] transition-colors hover:text-[#FAFAFA]"
                >
                  02 JD &amp; Resume Lab
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => {
                    onNavigateTab("interview");
                    scrollToTop();
                  }}
                  className="text-left text-[#A1A1AA] transition-colors hover:text-[#FAFAFA]"
                >
                  03 Coding &amp; Viva Arena
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => {
                    onNavigateTab("projects");
                    scrollToTop();
                  }}
                  className="text-left text-[#A1A1AA] transition-colors hover:text-[#FAFAFA]"
                >
                  04 What-If &amp; GitHub Proof
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => {
                    onNavigateTab("analytics");
                    scrollToTop();
                  }}
                  className="text-left text-[#A1A1AA] transition-colors hover:text-[#FAFAFA]"
                >
                  05 Dataset &amp; Roadmap
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => {
                    onNavigateTab("progress");
                    scrollToTop();
                  }}
                  className="text-left text-[#A1A1AA] transition-colors hover:text-[#FAFAFA]"
                >
                  06 My Progress
                </button>
              </li>
            </ul>
          </div>

          {/* Column 3: Account & Voice */}
          <div>
            <h3 className="mb-4 text-xs font-semibold text-[#FAFAFA]">Account &amp; controls</h3>
            <ul className="space-y-3 text-xs">
              <li>
                <button
                  type="button"
                  onClick={() => {
                    onNavigateTab("profile");
                    scrollToTop();
                  }}
                  className="text-left text-[#A1A1AA] transition-colors hover:text-[#FAFAFA]"
                >
                  Profile &amp; Settings
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => {
                    onNavigateTab("overview");
                    window.dispatchEvent(
                      new CustomEvent("das-toggle-focus", { detail: { focus: true } })
                    );
                    scrollToTop();
                    setTimeout(() => document.getElementById("das-command-input")?.focus(), 180);
                  }}
                  className="text-left text-[#A1A1AA] transition-colors hover:text-[#FAFAFA]"
                >
                  Focus DAS 3D voice coach
                </button>
              </li>
            </ul>
          </div>
        </div>

        {/* Bottom Legal Bar */}
        <div className="mt-14 flex flex-col items-center justify-between gap-4 border-t border-white/[0.07] pt-6 text-xs text-[#8A8A92] sm:flex-row">
          <p>© {currentYear} Pathfinder 2.0 Career Intelligence. All rights reserved.</p>
          <div className="flex items-center gap-5">
            <button
              type="button"
              onClick={() => openCompliance("privacy")}
              className="text-xs text-[#A1A1AA] transition-colors hover:text-[#FAFAFA]"
            >
              Privacy
            </button>
            <button
              type="button"
              onClick={() => openCompliance("terms")}
              className="text-xs text-[#A1A1AA] transition-colors hover:text-[#FAFAFA]"
            >
              Terms
            </button>
            <button
              type="button"
              onClick={scrollToTop}
              className="pf-btn-secondary inline-flex h-10 items-center rounded-lg px-4 text-xs text-[#D4D4D8] hover:text-[#FAFAFA]"
            >
              Back to top
            </button>
          </div>
        </div>
      </div>

      <ComplianceModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        type={modalType}
      />
    </footer>
  );
};
