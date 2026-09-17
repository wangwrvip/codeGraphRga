import { describe, expect, it } from 'vitest';
import { parseSvnLogXml } from './log-xml';

const SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<log>
<logentry revision="4160">
<author>zhangsan</author>
<date>2026-01-10T03:22:11.000000Z</date>
<paths>
<path action="M" kind="file">/trunk/NVR_APP/branches/projectMixmultiple/app_config/main.c</path>
<path action="A" kind="dir">/trunk/NVR_APP/branches/projectMixmultiple/ff_mpi</path>
</paths>
<msg>修复录像文件覆盖问题</msg>
</logentry>
<logentry revision="4159">
<author>lisi</author>
<date>2026-01-09T08:00:00.000000Z</date>
<msg>初始化分支</msg>
</logentry>
</log>`;

describe('parseSvnLogXml', () => {
  it('解析 revision/author/date/msg/changedFiles', () => {
    const entries = parseSvnLogXml(SAMPLE);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ revision: 4160, author: 'zhangsan', message: '修复录像文件覆盖问题' });
    expect(entries[0].changedFiles).toHaveLength(2);
    expect(entries[0].changedFiles[0]).toContain('main.c');
    expect(entries[1].changedFiles).toEqual([]);
  });
  it('空 log 返回空数组', () => {
    expect(parseSvnLogXml('<?xml version="1.0"?><log></log>')).toEqual([]);
  });
});
