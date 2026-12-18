'use strict';
// Shared command-line handling for the two feed servers.
const {parseArgs} = require('node:util');
const {scenarios} = require('./scenarios.cjs');

const HELP = `Options
  --port N            Port to listen on (0 picks a free port)
  --scenario NAME     Failure to simulate. Combine with commas. Default: none
  --list-scenarios    Print every scenario and exit
  --dataset NAME      incident (default, 9 orders and 4 accounts) or synthetic
  --seed N            Seed for synthetic data. Default: 42
  --count N           Number of synthetic orders, 10 to 10000. Default: 30
  --page-size N       Records per page when the client sends no limit. Default: 2
  --fail-times N      Failed attempts before timeout or temporary_failure recovers, or "always"
  --captured-at TIME  Override the snapshot time, e.g. 2026-12-18T12:00:00.000Z, or "now"
  --token TEXT        Require "Authorization: Bearer TEXT". Also read from MOCK_FEED_TOKEN
  --help              Show this text`;

function wholeNumber(text, name) {
  if (!/^\d+$/.test(text)) throw Error('--' + name + ' must be a whole number');
  return Number(text);
}

function parseOptions(argv, defaultPort) {
  const {values} = parseArgs({args: argv, strict: true, allowPositionals: false, options: {
    port: {type: 'string'}, scenario: {type: 'string'}, 'list-scenarios': {type: 'boolean'},
    dataset: {type: 'string'}, seed: {type: 'string'}, count: {type: 'string'},
    'page-size': {type: 'string'}, 'fail-times': {type: 'string'}, 'captured-at': {type: 'string'}, token: {type: 'string'},
    help: {type: 'boolean'}
  }});
  const options = {
    help: values.help === true,
    listScenarios: values['list-scenarios'] === true,
    port: values.port === undefined ? defaultPort : wholeNumber(values.port, 'port'),
    scenario: values.scenario ?? 'none',
    dataset: values.dataset ?? 'incident',
    capturedAt: values['captured-at']
  };
  const token = values.token ?? process.env.MOCK_FEED_TOKEN;
  if (token) options.token = token;
  if (options.port > 65535) throw Error('--port must be 65535 or lower');
  if (values.seed !== undefined) options.seed = wholeNumber(values.seed, 'seed');
  if (values.count !== undefined) options.count = wholeNumber(values.count, 'count');
  if (values['page-size'] !== undefined) options.pageSize = wholeNumber(values['page-size'], 'page-size');
  if (values['fail-times'] !== undefined) {
    options.failTimes = values['fail-times'] === 'always' ? Infinity : wholeNumber(values['fail-times'], 'fail-times');
  }
  return options;
}

async function runCli({feed, defaultPort, create, argv = process.argv.slice(2)}) {
  try {
    const options = parseOptions(argv, defaultPort);
    if (options.help) return console.log('Mock ' + feed + ' feed\n\n' + HELP);
    if (options.listScenarios) {
      for (const [name, {summary, feeds}] of Object.entries(scenarios)) {
        if (!feeds || feeds.includes(feed)) console.log(name.padEnd(22) + summary);
      }
      return;
    }
    const server = create({...options, log: line => console.log(line)});
    const {url} = await server.listen(options.port);
    console.log(feed + ' feed listening on ' + url + ' (dataset ' + options.dataset + ', scenario ' + options.scenario + (options.token ? ', token required' : '') + ')');
    const stop = () => server.close().then(() => process.exit(0));
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch (error) {
    console.error(error.code === 'EADDRINUSE' ? 'That port is already in use. Pass --port with another number.' : error.message);
    process.exitCode = 1;
  }
}

module.exports = {runCli, parseOptions};
