/*
 * Ushering Ministry web app (for ushers with an iPhone).
 * These values are public: they only say which Firebase project to use.
 * The Firestore rules decide what anyone may read or write.
 *
 * webAppId and vapidKey come from Firebase console:
 *   webAppId  = Project settings > General > Your apps > Web app > appId
 *   vapidKey  = Project settings > Cloud Messaging > Web Push certificates > Key pair
 * Until both are filled in, the app works but cannot turn on notifications.
 */
window.USHER_WEB_CONFIG = {
    firebase: {
        apiKey: 'AIzaSyCLtMj0KAP227xHOBGLl9i_0z_6qlMbo8c',
        authDomain: 'ushering-ministry.firebaseapp.com',
        projectId: 'ushering-ministry',
        databaseURL: 'https://ushering-ministry-default-rtdb.asia-southeast1.firebasedatabase.app',
        storageBucket: 'ushering-ministry.firebasestorage.app',
        messagingSenderId: '1029249194602',
        appId: '1:1029249194602:web:290c1052b886375f980813'
    },
    vapidKey: 'BCsK0phbZNlt7HoDdEi5ZnaztfngDcL_mpWqQ_FIsnKosI__V5YI82JU0PYsc3bJSMw409zR9EBBgxPWsWcXIQc'
};
