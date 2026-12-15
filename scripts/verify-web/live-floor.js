'use strict';
// Live-site checks: one third party's outage is reported, but too few answering at all means our own network is down.
const enough = (answered, total) => total > 0 && answered * 2 >= total;
const say = (answered, total) => (enough(answered, total)
  ? `live sites that did not answer (a third party's outage, not ours; ${answered} of ${total} answered)`
  : `too few live sites answered (${answered} of ${total}): the runner's network, not a third party`);
module.exports = { enough, say };
