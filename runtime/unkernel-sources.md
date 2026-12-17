# Unkernel source and notices

The runtime uses the unmodified browser distribution from the npm package
`unkernel@0.3.0-261202-b033dc7`. The npm lockfile pins the package's integrity.
The distribution's [GPL license](unkernel/LICENSE),
[MIT license](unkernel/LICENSE-MIT) and
[third-party notices](unkernel/THIRD-PARTY.md) are served alongside it.

[Download the complete source collection for this runtime](https://github.com/ArchiveBox/archivebox-unkernel/releases/download/unkernel-source-0.3.0-261202-b033dc7/unkernel-0.3.0-261202-b033dc7-source.tar)
(459.54 MiB; SHA-256 `3ced593e072f3b969108c7aa247aeff62e2bb3997d298a9c875a984c2b895dbb`).
The [ArchiveBox release](https://github.com/ArchiveBox/archivebox-unkernel/releases/tag/unkernel-source-0.3.0-261202-b033dc7) keeps this source
available independently of runtime updates. The archive includes build commands
and a checksum manifest tying each component to the pinned distribution.

- [Upstream Unkernel source archive](https://codeload.github.com/pithings/unkernel/tar.gz/b033dc7b5026b31c3eb8491ccb36559e5f2fc306)
  ([build instructions](https://github.com/pithings/unkernel/blob/b033dc7b5026b31c3eb8491ccb36559e5f2fc306/README.md#-building-from-source)).
  This includes the JavaScript SDK, emulator, Linux and renderer patches,
  shaders, configuration, and scripts used to build the browser distribution.
- `unkernel.wasm`: [Linux 7.3.4 base source](https://cdn.kernel.org/pub/linux/kernel/v7.x/linux-7.3.4.tar.xz)
  plus [Unkernel's Linux patches](https://github.com/pithings/unkernel/tree/b033dc7b5026b31c3eb8491ccb36559e5f2fc306/kernel/patches/linux).
  The base initramfs includes Alpine's `busybox-static` 1.37.0-r31 from
  [BusyBox 1.37.0 source](https://busybox.net/downloads/busybox-1.37.0.tar.bz2)
  and [Alpine's exact recipe, patches and configuration](https://gitlab.alpinelinux.org/alpine/aports/-/archive/c3ef5d10e6ef6528852c51f0564963e2f8c1be19/aports-c3ef5d10e6ef6528852c51f0564963e2f8c1be19.tar.gz?path=main/busybox).
- `virgl.mjs` and `virgl.wasm`:
  [virglrenderer 1.3.0 source](https://gitlab.freedesktop.org/virgl/virglrenderer/-/archive/ca50e008863837e094747a69974dde3ae148aeaa/virglrenderer-ca50e008863837e094747a69974dde3ae148aeaa.tar.gz)
  with [Unkernel's patches](https://github.com/pithings/unkernel/tree/b033dc7b5026b31c3eb8491ccb36559e5f2fc306/gl/patches/virglrenderer),
  built with [Emscripten 6.0.13](https://github.com/emscripten-core/emscripten/tree/6.0.13)
  and the [pinned build inputs](https://github.com/pithings/unkernel/blob/b033dc7b5026b31c3eb8491ccb36559e5f2fc306/gl/wasm/pins.sh).
- `kwvk-naga.wasm`: [Unkernel's translator source, Cargo manifest and pinned Rust dependencies](https://github.com/pithings/unkernel/tree/b033dc7b5026b31c3eb8491ccb36559e5f2fc306/vk/naga).
