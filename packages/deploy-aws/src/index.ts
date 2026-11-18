// AWS App Runner, a provider of deploy's (docs/deploy-plan.md 5.5). The access
// key is write-only: every request is signed by Drydock (SigV4) for AWS's
// domains, and the package never reads it. The ECR login is the short-lived
// token ECR issues, kept by Drydock; variables go into Secrets Manager and
// the service reads them from there.

const fail = (m: string): never => {
  throw new Error(m);
};
const short = (s: string) => String(s ?? '').slice(0, 7);
const slug = (s: string, n = 40) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, n)
    .replace(/-+$/, '');

const TARGET: Record<string, [string, string]> = { ecr: ['AmazonEC2ContainerRegistry_V20150921', '1.1'], apprunner: ['AppRunner', '1.0'], secretsmanager: ['secretsmanager', '1.1'], logs: ['Logs_20140328', '1.1'] };
const region = (c: any) => String(c?.values?.region ?? '') || fail('the connection needs a region');
const host = (c: any, service: string) => (service === 'ecr' ? `api.ecr.${region(c)}.amazonaws.com` : `${service}.${region(c)}.amazonaws.com`);
/** An AWS endpoint: its own, or the connection's api (tests) with the service's name. */
const endpoint = (c: any, service: string) => (c?.values?.api ? `${String(c.values.api).replace(/\/$/, '')}/${service}/` : `https://${host(c, service)}/`);
const auth = (c: any, service: string) => {
  if (!c?.secrets?.accessKeyId || !c?.secrets?.secretAccessKey) fail('the connection has no access key');
  return { kind: 'aws4', accessKey: c.secrets.accessKeyId, secretKey: c.secrets.secretAccessKey, region: region(c), service };
};

/** A JSON API call (ECR, App Runner, Secrets Manager, CloudWatch Logs), signed by Drydock. */
async function call(ctx: any, c: any, service: string, op: string, input: unknown, opts: { capture?: Record<string, string>; redact?: string[]; okIf?: string } = {}) {
  const [prefix, version] = TARGET[service];
  const r = await ctx.host.request({ method: 'POST', url: endpoint(c, service), headers: { 'content-type': `application/x-amz-json-${version}`, 'x-amz-target': `${prefix}.${op}` }, body: typeof input === 'string' ? input : JSON.stringify(input), auth: auth(c, service), timeoutMs: 60_000, ...(opts.capture ? { capture: opts.capture } : {}), ...(opts.redact ? { redact: opts.redact } : {}) });
  let json: any = null;
  try {
    json = r.body ? JSON.parse(r.body) : null;
  } catch {}
  const type = String(json?.__type ?? '').split('#').pop();
  if (r.status >= 400 && opts.okIf && type === opts.okIf) return { status: r.status, json, notFound: true, captured: undefined };
  if (r.status === 403 || type === 'AccessDeniedException') fail(`the key may not do this (${service} ${op}): give its user the policy the form shows`);
  if (/UnrecognizedClient|InvalidSignature|ExpiredToken/.test(type)) fail(`AWS refused the key (${type}): it may have been deleted or rotated`);
  if (r.status >= 400) fail(`AWS ${service} ${op} said ${type || r.status}: ${json?.message ?? json?.Message ?? r.body.slice(0, 200)}`);
  return { status: r.status, json, notFound: false, captured: r.captured };
}

/** App Runner serves https; a pretend API (tests) serves its app as it serves itself */
const scheme = (c: any) => (String(c?.values?.api ?? '').startsWith('http://') ? 'http' : 'https');
const serviceName = (a: any) => slug(`drydock-${a.environment.key}-${a.workspace}`, 40);
const repoName = (a: any) => `drydock/${slug(a.workspace, 60)}-${slug(a.environment.key, 20)}`;
const secretName = (a: any, v: string) => `drydock/${a.workspace}/${a.environment.key}/${v}`;

export default {
  tools: {
    'deploy-aws.describe': async () => ({
      label: 'AWS',
      connection: true,
      remote: true,
      summary: 'App Runner, from images in ECR; variables in Secrets Manager.',
      labelHint: 'Company account',
      heldBy: [
        { value: 'reference', label: 'From your password manager', note: 'Only references are saved; the keys are read when a deploy uses them.' },
        { value: 'stored', label: 'An access key, stored here', note: 'Encrypted on this machine, never shown again. It lasts until you rotate it. (Signing in through IAM Identity Center, with hour-long keys, is not built yet.)' },
      ],
      fields: [
        { name: 'accessKeyId', label: 'Access key ID', secret: true },
        { name: 'secretAccessKey', label: 'Secret access key', secret: true },
        { name: 'region', label: 'Region', kind: 'select', options: ['eu-west-2', 'eu-west-1', 'eu-central-1', 'us-east-1', 'us-east-2', 'us-west-2', 'ap-south-1', 'ap-southeast-1', 'ap-southeast-2', 'ap-northeast-1'].map((r) => ({ value: r, label: r })) },
        { name: 'accessRole', label: 'App Runner’s ECR access role (ARN)', placeholder: 'arn:aws:iam::123456789012:role/drydock-apprunner-access', hint: 'Lets App Runner pull from ECR.' },
        { name: 'instanceRole', label: 'The service’s instance role (ARN)', placeholder: 'arn:aws:iam::123456789012:role/drydock-apprunner-instance', hint: 'Lets the app read its variables from Secrets Manager.' },
      ],
      permissions: {
        title: 'Make an IAM user for Drydock',
        note: 'with only this policy (root keys are refused):',
        text: JSON.stringify(
          {
            Version: '2012-10-17',
            Statement: [
              { Effect: 'Allow', Action: ['apprunner:CreateService', 'apprunner:UpdateService', 'apprunner:DescribeService', 'apprunner:ListServices', 'apprunner:DeleteService', 'apprunner:PauseService', 'apprunner:ResumeService', 'apprunner:StartDeployment'], Resource: '*' },
              { Effect: 'Allow', Action: ['ecr:CreateRepository', 'ecr:DescribeRepositories', 'ecr:GetAuthorizationToken', 'ecr:BatchCheckLayerAvailability', 'ecr:InitiateLayerUpload', 'ecr:UploadLayerPart', 'ecr:CompleteLayerUpload', 'ecr:PutImage', 'ecr:BatchGetImage'], Resource: '*' },
              { Effect: 'Allow', Action: ['secretsmanager:CreateSecret', 'secretsmanager:PutSecretValue', 'secretsmanager:DescribeSecret', 'secretsmanager:DeleteSecret'], Resource: 'arn:aws:secretsmanager:*:*:secret:drydock/*' },
              { Effect: 'Allow', Action: ['logs:FilterLogEvents', 'logs:DescribeLogGroups'], Resource: '*' },
              { Effect: 'Allow', Action: 'iam:PassRole', Resource: ['arn:aws:iam::*:role/drydock-apprunner-access', 'arn:aws:iam::*:role/drydock-apprunner-instance'] },
            ],
          },
          null,
          2,
        ),
        help: { url: 'https://console.aws.amazon.com/iam/home#/users', label: 'IAM users in the console' },
      },
    }),

    'deploy-aws.check': async (a: any, ctx: any) => {
      const c = a.connection;
      try {
        const sts = c?.values?.api ? `${String(c.values.api).replace(/\/$/, '')}/sts/` : `https://sts.${region(c)}.amazonaws.com/`;
        const r = await ctx.host.request({ method: 'POST', url: sts, headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' }, body: 'Action=GetCallerIdentity&Version=2011-06-15', auth: auth(c, 'sts'), timeoutMs: 30_000 });
        if (r.status >= 400) return { ok: false, problems: [/InvalidClientTokenId|SignatureDoesNotMatch/.test(r.body) ? 'AWS refused the key: it may have been deleted or rotated' : `AWS said ${r.status}`] };
        const arn = /<Arn>([^<]+)<\/Arn>/.exec(r.body)?.[1] ?? '';
        if (/:root$/.test(arn)) return { ok: false, account: arn, problems: ['these are the account’s root keys: make an IAM user with only the policy shown, and use its key'] };
        const allows: string[] = [];
        const problems: string[] = [];
        await call(ctx, c, 'apprunner', 'ListServices', { MaxResults: 1 }).then(() => allows.push('App Runner'), (e) => problems.push(e.message));
        await call(ctx, c, 'ecr', 'DescribeRepositories', { maxResults: 1 }).then(() => allows.push('ECR'), (e) => problems.push(e.message));
        if (!c.values?.accessRole) problems.push('App Runner’s ECR access role is missing');
        return { ok: problems.length === 0, account: arn, allows, problems };
      } catch (e) {
        return { ok: false, problems: [(e as Error).message] };
      }
    },

    'deploy-aws.plan': async (a: any) => ({
      build: 'image',
      // pushed to ECR already (a rollback, a promote): no push again
      push: !/\.dkr\.ecr\./.test(String(a.release?.ref ?? '')),
      platform: 'linux/amd64',
      image: `drydock/${slug(a.workspace)}-${slug(a.environment.key)}`,
      steps: ['build the image here, for linux/amd64', `push it to ECR (${repoName(a)})`, 'put the variables in Secrets Manager', `${a.environment.url ? 'update' : 'create'} the App Runner service ${serviceName(a)} (${a.environment.settings?.cpu ?? '0.25 vCPU'}, ${a.environment.settings?.memory ?? '0.5 GB'})`, 'wait until it is RUNNING'],
      create: a.environment.url ? [] : [`the App Runner service ${serviceName(a)}`, `the ECR repository ${repoName(a)}, if there is none`],
      cost: 'about $5 a month idle at 0.25 vCPU and 0.5 GB, more when busy (App Runner bills per second)',
    }),

    'deploy-aws.push': async (a: any, ctx: any) => {
      const c = a.connection;
      const image = a.release.image ?? fail('the release has no image');
      const repo = await call(ctx, c, 'ecr', 'CreateRepository', { repositoryName: repoName(a), imageScanningConfiguration: { scanOnPush: true } }, { okIf: 'RepositoryAlreadyExistsException' });
      const uri = repo.notFound ? (await call(ctx, c, 'ecr', 'DescribeRepositories', { repositoryNames: [repoName(a)] })).json.repositories[0].repositoryUri : repo.json.repository.repositoryUri;
      // ECR's own login, valid 12 hours, kept by Drydock: the package never sees it
      const tok = await call(ctx, c, 'ecr', 'GetAuthorizationToken', {}, { capture: { auth: '/authorizationData/0/authorizationToken' } });
      const registry = String(uri).split('/')[0];
      const target = `${uri}:${short(a.release.commit)}`;
      const dir = `.drydock/deploy/docker-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const run = (command: string[], extra: object = {}) => ctx.host.processes.run({ workspace: a.workspace, command, env: { DOCKER_CONFIG: dir }, ...extra });
      try {
        const w = await run(['/bin/sh', '-c', 'umask 077 && mkdir -p "$DOCKER_CONFIG" && cat > "$DOCKER_CONFIG/config.json"'], { stdin: JSON.stringify({ auths: { [registry]: { auth: `{{secret:${tok.captured.auth}}}` } } }) });
        if (w.code !== 0) fail('could not write the registry login');
        const t = await run(['docker', 'tag', image, target]);
        if (t.code !== 0) fail(`docker tag failed: ${t.lines.map((l: any) => l.text).join(' ')}`);
        const p = await run(['docker', 'push', target]);
        if (p.code !== 0) fail(`docker push failed: ${p.lines.slice(-2).map((l: any) => l.text).join(' ')}`);
        return { ref: target, log: p.lines.map((l: any) => l.text).slice(-2) };
      } finally {
        await ctx.host.processes.run({ workspace: a.workspace, command: ['rm', '-rf', dir] }).catch(() => {});
      }
    },

    'deploy-aws.release': async (a: any, ctx: any) => {
      const c = a.connection;
      const env = a.environment;
      const ref = String(a.release.ref ?? fail('the release was not pushed to ECR'));
      // each variable in Secrets Manager; the service reads it by its ARN
      const secrets: Record<string, string> = {};
      for (const [name, value] of Object.entries<string>(a.variables ?? {})) {
        const id = secretName(a, name);
        const got = await call(ctx, c, 'secretsmanager', 'DescribeSecret', { SecretId: id }, { okIf: 'ResourceNotFoundException' });
        const body = (k: string) => `{"${k}":${JSON.stringify(id)},"SecretString":"${String(value).replace(/^\{\{secret:(.+)\}\}$/, '{{secret:$1|json}}')}"}`;
        secrets[name] = got.notFound ? (await call(ctx, c, 'secretsmanager', 'CreateSecret', body('Name'))).json.ARN : ((await call(ctx, c, 'secretsmanager', 'PutSecretValue', body('SecretId'))), got.json.ARN);
      }
      const source = {
        ImageRepository: { ImageIdentifier: ref, ImageRepositoryType: 'ECR', ImageConfiguration: { Port: String(a.profile?.port ?? 8080), RuntimeEnvironmentSecrets: secrets } },
        AutoDeploymentsEnabled: false,
        AuthenticationConfiguration: { AccessRoleArn: c.values?.accessRole ?? fail('the connection needs App Runner’s ECR access role') },
      };
      const instance = { Cpu: env.settings?.cpu ?? '0.25 vCPU', Memory: env.settings?.memory ?? '0.5 GB', ...(c.values?.instanceRole ? { InstanceRoleArn: c.values.instanceRole } : {}) };
      const health = { Protocol: 'HTTP', Path: env.health || a.profile?.health || '/' };
      let arn = env.providerId as string | null;
      if (arn && (await call(ctx, c, 'apprunner', 'DescribeService', { ServiceArn: arn }, { okIf: 'ResourceNotFoundException' })).notFound) arn = null;
      const svc = arn ? (await call(ctx, c, 'apprunner', 'UpdateService', { ServiceArn: arn, SourceConfiguration: source, InstanceConfiguration: instance, HealthCheckConfiguration: health })).json.Service : (await call(ctx, c, 'apprunner', 'CreateService', { ServiceName: serviceName(a), SourceConfiguration: source, InstanceConfiguration: instance, HealthCheckConfiguration: health })).json.Service;
      arn = svc.ServiceArn;
      const until = Date.now() + 20 * 60_000;
      let status = svc.Status;
      let url = svc.ServiceUrl;
      while (status !== 'RUNNING') {
        ctx.signal?.throwIfAborted();
        if (['CREATE_FAILED', 'DELETED', 'DELETE_FAILED', 'PAUSED'].includes(status)) fail(`App Runner says the service is ${status}: see its event log in the console`);
        if (Date.now() > until) fail(`App Runner's service is still ${status} after 20 minutes`);
        await new Promise((r) => setTimeout(r, Number(env.settings?.pollMs ?? 5000)));
        const d = (await call(ctx, c, 'apprunner', 'DescribeService', { ServiceArn: arn })).json.Service;
        status = d.Status;
        url = d.ServiceUrl ?? url;
      }
      return { url: env.domain ? `https://${env.domain}/` : `${scheme(c)}://${url}/`, providerId: arn, log: [`App Runner service ${serviceName(a)} is RUNNING ${short(a.release.commit)}`] };
    },

    'deploy-aws.status': async (a: any, ctx: any) => {
      const arn = a.environment.providerId;
      if (!arn) return { state: 'missing' };
      const got = await call(ctx, a.connection, 'apprunner', 'DescribeService', { ServiceArn: arn }, { okIf: 'ResourceNotFoundException' });
      if (got.notFound) return { state: 'missing' };
      const s = got.json.Service.Status;
      return { state: s === 'RUNNING' ? 'running' : s === 'PAUSED' ? 'stopped' : 'failing', url: `${scheme(a.connection)}://${got.json.Service.ServiceUrl}/` };
    },

    'deploy-aws.logs': async (a: any, ctx: any) => {
      const arn = String(a.environment.providerId ?? '');
      if (!arn) return { lines: [], next: 0 };
      const id = arn.split('/').pop();
      const r = await call(ctx, a.connection, 'logs', 'FilterLogEvents', { logGroupName: `/aws/apprunner/${serviceName(a)}/${id}/application`, startTime: Date.now() - 6 * 3_600_000, limit: 1000 }, { redact: a.redact ?? [], okIf: 'ResourceNotFoundException' });
      const all = (r.json?.events ?? []).map((e: any, n: number) => ({ n, at: new Date(e.timestamp).toISOString(), stream: 'stdout', text: String(e.message ?? '').replace(/\n$/, '') }));
      return { lines: all.filter((l: any) => l.n >= Number(a.from ?? 0)), next: all.length };
    },

    'deploy-aws.control': async (a: any, ctx: any) => {
      const arn = a.environment.providerId ?? fail('nothing is deployed there');
      const op = { restart: 'StartDeployment', stop: 'PauseService', start: 'ResumeService' }[String(a.action) as 'restart'] ?? fail('action is restart, stop or start');
      await call(ctx, a.connection, 'apprunner', op, { ServiceArn: arn });
      return { ok: true };
    },

    'deploy-aws.destroy': async (a: any, ctx: any) => {
      const c = a.connection;
      const removed: string[] = [];
      if (a.environment.providerId) {
        const d = await call(ctx, c, 'apprunner', 'DeleteService', { ServiceArn: a.environment.providerId }, { okIf: 'ResourceNotFoundException' });
        if (!d.notFound) removed.push(`the App Runner service ${serviceName(a)}`);
      }
      for (const v of a.profile?.variables ?? []) {
        const d = await call(ctx, c, 'secretsmanager', 'DeleteSecret', { SecretId: secretName(a, v.name), ForceDeleteWithoutRecovery: true }, { okIf: 'ResourceNotFoundException' });
        if (!d.notFound) removed.push(`the secret ${secretName(a, v.name)}`);
      }
      return { removed };
    },
  },
};
