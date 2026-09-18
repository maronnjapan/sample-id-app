'use strict';

// UI の設定上書き。ローカルでは暗号スイートの制限を外して Node.js のデフォルトを使う
const config = {
    local: {
        serverCipherSuites: null,
    },
};

module.exports = function () {
    let env = process.env.APP_ENV ? process.env.APP_ENV : 'local';
    const c = config[env];
    c.env = env;
    return c;
};
