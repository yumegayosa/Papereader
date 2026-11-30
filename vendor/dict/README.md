# Dictionary data

- `ecdict-academic.json`：Papereader 的离线学术子集，由 ECDICT 生成，约 65,000 个词头、33,000 条词形映射。ECDICT 使用 MIT 许可证，见 `ECDICT-LICENSE`。
- `freedict-eng-zho.json`：FreeDict + WikDict EN–ZH 备份词库，CC-BY-SA 3.0；仅在 ECDICT 子集加载失败时启用。
- `ecdict.mini.csv`：早期的小型 ECDICT 示例，保留作为历史文件，不再参与运行时查询。

重新生成学术子集：

```bash
python tools/build_ecdict.py <path-to-ecdict.csv>
```

生成脚本会优先保留有考试标签、高频或学术补词表中的词条；图注、论文引用等由阅读器本身处理。
