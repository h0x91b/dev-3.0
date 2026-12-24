/**
 * The two files of the `h0x91b/homebrew-dev3` tap, rendered whole on every stable release so their
 * dependencies and metadata stay under version control here.
 */

export function renderCask(version: string, dmgSha256: string): string {
	return `cask "dev3" do
  version "${version}"
  sha256 "${dmgSha256}"

  url "https://github.com/h0x91b/dev-3.0/releases/download/v#{version}/stable-macos-arm64-dev-3.0.dmg"
  name "dev-3.0"
  desc "Terminal-centric project manager for AI coding agents"
  homepage "https://h0x91b.github.io/dev-3.0/"

  # The app updates itself via the in-app updater, so most installs
  # drift ahead of the Caskroom-recorded version. Without this flag a
  # bulk \`brew upgrade\` tries to "upgrade" such installs and can rip
  # the bundle from under a running instance (or die mid-move on the
  # stale Caskroom state). auto_updates makes bulk \`brew upgrade\`
  # skip dev3; an explicit \`brew upgrade --cask dev3\` still works.
  auto_updates true
  depends_on arch: :arm64
  depends_on macos: :ventura
  depends_on formula: "git"
  # No tmux dependency: the app bundle ships its own self-contained
  # pinned tmux (Resources/app/tmux) — see decisions/2026/07/16/bundle-tmux-macos.md. Existing
  # installs with the h0x91b/dev3/tmux@3.6 keg keep working (the keg
  # is the second resolution tier after the bundled binary).
  depends_on formula: "cloudflared"

  app "dev-3.0.app"

  zap trash: [
    "~/Library/Application Support/dev3.electrobun.dev",
    "~/Library/Caches/dev3.electrobun.dev",
    "~/Library/Preferences/dev3.electrobun.dev.plist",
  ]
end
`;
}

/** `cli` maps a platform (`macos-arm64`) to the sha256 of its CLI tarball under `base`. */
export function renderFormula(version: string, base: string, cli: Record<string, string>): string {
	return `class Dev3 < Formula
  desc "Terminal-centric project manager for AI coding agents (CLI + headless)"
  homepage "https://h0x91b.github.io/dev-3.0/"
  version "${version}"
  license "Apache-2.0"

  on_macos do
    on_arm do
      url "${base}/dev3-cli-macos-arm64.tar.gz"
      sha256 "${cli["macos-arm64"]}"
    end
    on_intel do
      url "${base}/dev3-cli-macos-x64.tar.gz"
      sha256 "${cli["macos-x64"]}"
    end
  end

  on_linux do
    on_intel do
      url "${base}/dev3-cli-linux-x64.tar.gz"
      sha256 "${cli["linux-x64"]}"
    end
    on_arm do
      url "${base}/dev3-cli-linux-arm64.tar.gz"
      sha256 "${cli["linux-arm64"]}"
    end
  end

  # No tmux dependency on macOS: the tarball ships a self-contained
  # pinned tmux next to the binary (decisions/2026/07/16/bundle-tmux-macos.md). Linux tarballs
  # don't carry it yet, so Linux keeps the pinned keg — without it a
  # fresh Linux install on a tmux-less box would have no tmux at all.
  on_linux do
    depends_on "h0x91b/dev3/tmux@3.6"
  end
  depends_on "git"
  depends_on "cloudflared"

  def install
    # artifact-template ships in every CLI tarball (create-cli-tarball.sh)
    # and MUST land next to the binary in libexec — the app resolves it at
    # libexec/artifact-template. Without it, launching ANY task fails with
    # "Bundled dev3 artifact template not found".
    libexec.install "dev3", "dist", "artifact-template"
    chmod 0755, libexec/"dev3"
    # Bundled self-contained tmux (macOS tarballs only). The app
    # resolves it at libexec/tmux/tmux — next to the real binary,
    # same layout as the extracted tarball.
    if File.exist?("tmux")
      libexec.install "tmux"
      chmod 0755, libexec/"tmux/tmux"
    end
    # \`dev3\` is a single binary that is both the CLI and the headless
    # server (\`dev3 remote\` boots the server in-process). It serves the
    # UI from the sibling \`dist/\` resolved via realpath(execPath), so it
    # finds itself next to the real binary in libexec.
    bin.install_symlink libexec/"dev3"
  end

  test do
    assert_match "dev3", shell_output("#{bin}/dev3 --version")
  end
end
`;
}
