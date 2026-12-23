// Bundled into js/vendor/firebase.js with `npm run vendor`.
export { initializeApp } from 'firebase/app';
export {
  initializeFirestore, connectFirestoreEmulator, persistentLocalCache, persistentMultipleTabManager,
  doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc, onSnapshot,
  runTransaction, writeBatch, serverTimestamp, deleteField, query, orderBy, limit,
} from 'firebase/firestore';
export {
  getAuth, connectAuthEmulator, onAuthStateChanged, signInWithEmailAndPassword, signOut,
  reauthenticateWithCredential, EmailAuthProvider, setPersistence, browserLocalPersistence,
} from 'firebase/auth';
