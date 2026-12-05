import { Injectable } from '@angular/core';
import { initializeApp, FirebaseApp } from 'firebase/app';
import { initializeAuth, browserSessionPersistence, browserPopupRedirectResolver, Auth } from 'firebase/auth';
import { getFirestore, Firestore } from 'firebase/firestore';
import { getStorage, FirebaseStorage } from 'firebase/storage';
import { environment } from '../../../environments/environment';

@Injectable({
  providedIn: 'root',
})
export class FirebaseService {
  private app: FirebaseApp;
  private authInstance: Auth;
  private firestoreInstance: Firestore;
  private storageInstance: FirebaseStorage;

  constructor() {
    this.app = initializeApp(environment.firebase);
    // Initialize with tab-scoped storage before any Auth listener can restore
    // the default shared identity or broadcast a different account to other tabs.
    this.authInstance = initializeAuth(this.app, {
      persistence: browserSessionPersistence,
      popupRedirectResolver: browserPopupRedirectResolver,
    });
    this.firestoreInstance = getFirestore(this.app);
    this.storageInstance = getStorage(this.app);
  }

  get auth(): Auth {
    return this.authInstance;
  }

  get firestore(): Firestore {
    return this.firestoreInstance;
  }

  get storage(): FirebaseStorage {
    return this.storageInstance;
  }
}
