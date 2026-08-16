const fs = require('fs');
const path = require('path');

const hasGoogleServices = fs.existsSync(
  path.join(__dirname, 'android', 'app', 'google-services.json')
);

module.exports = {
  dependencies: hasGoogleServices
    ? {}
    : {
        '@react-native-firebase/app': { platforms: { android: null, ios: null } },
        '@react-native-firebase/messaging': { platforms: { android: null, ios: null } },
      },
};
