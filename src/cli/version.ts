import { checkSbx, describeSbx } from '../sbx.ts';
import { command } from './command.ts';

export const version = command({
  name: 'version',
  summary: 'Show the versions of the factory, Archon and sbx',
  options: { json: { type: 'boolean', help: 'Answer in JSON, for scripts' } },
  async run({ values, context: { manifest, env, out } }) {
    if (manifest === undefined) {
      out(values.json ? JSON.stringify({ manifest: null }) : 'wozka, running from source (not a release build)');
      return 0;
    }
    const sbx = await checkSbx(manifest.sbxTested, env);
    if (values.json) {
      out(JSON.stringify({ manifest, sbx }, null, 2));
    } else {
      out(`wozka ${manifest.factory}`);
      out(`Archon ${manifest.archon.version} (commit ${manifest.archon.commit})`);
      out(describeSbx(sbx, manifest.sbxTested));
    }
    return 0;
  },
});
