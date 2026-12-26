import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Component, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription, timer } from 'rxjs';

interface NotarizedBlock {
  hash: string;
  previousHash: string;
  height: number;
  notaryHash: string;
  notaryHeight: number;
  txid: string;
  vout: number;
  depth: number;
  weight: string;
}
interface NotaryResponse {
  apiVersion: number;
  status: 'ready' | 'syncing';
  network: { chain: string; genesisHash: string; challengeHash: string };
  snapshot: { hash: string; height: number };
  validation: 'intrinsic-pow' | string;
  weightingPower: number;
  progress?: { nextHeight: number; nextOffset: number };
  chains: { tipHash: string; tipHeight: number; noteCount: number; historyComplete: boolean }[];
  totalChains: number;
  chainOffset: number;
  selectedChain: { tipHash: string; tipHeight: number; noteCount: number; historyComplete: boolean } | null;
  notes: NotarizedBlock[];
  lookup: null | { status: 'found'; height: number; block: NotarizedBlock } | { status: 'not_found'; height?: number } | { status: 'gap'; height: number };
}

@Component({
  selector: 'app-notarizations',
  templateUrl: './notarizations.component.html',
  styleUrls: ['./notarizations.component.scss'],
  standalone: false,
})
export class NotarizationsComponent implements OnInit, OnDestroy {
  data: NotaryResponse | null = null;
  loading = true;
  error = '';
  selectionNotice = '';
  query = '';
  queryKind: 'height' | 'hash' = 'height';
  chainOffset = 0;
  selectedChainHash = '';
  private sub?: Subscription;
  private routeSub?: Subscription;
  private pollSub?: Subscription;
  private retries = 0;

  constructor(private http: HttpClient, private route: ActivatedRoute, private router: Router) {}

  ngOnInit(): void {
    this.routeSub = this.route.queryParamMap.subscribe(params => {
      this.query = params.get('height') || params.get('hash') || '';
      this.queryKind = params.has('hash') ? 'hash' : 'height';
      this.data = null;
      this.load();
    });
    this.pollSub = timer(15000, 15000).subscribe(() => this.load());
  }

  load(): void {
    this.sub?.unsubscribe();
    this.loading = true;
    this.error = '';
    let params = new HttpParams().set('chainOffset', String(this.chainOffset));
    const requestedChain = this.selectedChainHash;
    if (requestedChain) { params = params.set('chain', requestedChain); }
    const q = this.route.snapshot.queryParamMap;
    if (q.has('height')) { params = params.set('height', q.get('height')!); }
    if (q.has('hash')) { params = params.set('hash', q.get('hash')!); }
    this.sub = this.http.get<NotaryResponse>('/api/v1/notarizations', { params }).subscribe({
      next: result => {
        this.data = result;
        this.loading = false;
        this.retries = 0;
      },
      error: (err: HttpErrorResponse) => {
        if (err.status === 503 && err.error?.status === 'syncing') {
          this.data = err.error as NotaryResponse;
          this.loading = false;
          this.error = '';
          if (this.retries < 8) {
            const delay = Math.min(15000, 2000 + this.retries * 1500);
            this.retries++;
            this.sub = timer(delay).subscribe(() => this.load());
          }
        } else {
          this.loading = false;
          if (err.status === 404 && requestedChain) {
            this.selectedChainHash = '';
            this.chainOffset = 0;
            this.data = null;
            this.selectionNotice = 'The selected branch anchor is no longer available. Showing the latest observed branch.';
            this.load();
            return;
          }
          this.data = null;
          this.error = err.error?.error || 'Unable to load notarynet evidence.';
        }
      },
    });
  }

  selectChain(hash: string): void {
    this.selectedChainHash = hash;
    this.selectionNotice = '';
    this.data = { ...this.data!, selectedChain: this.data!.chains.find(c => c.tipHash === hash) || this.data!.selectedChain };
    this.load();
  }

  useLatestBranch(): void {
    this.selectedChainHash = '';
    this.chainOffset = 0;
    this.selectionNotice = '';
    this.load();
  }

  pageChains(delta: number): void {
    this.chainOffset = Math.max(0, this.chainOffset + delta * 50);
    this.data = null;
    this.load();
  }

  lookup(): void {
    if (!this.query.trim()) { return; }
    const key = this.queryKind;
    this.router.navigate([], { relativeTo: this.route, queryParams: { height: key === 'height' ? this.query.trim() : null, hash: key === 'hash' ? this.query.trim() : null }, queryParamsHandling: 'merge' });
  }

  clearLookup(): void {
    this.query = '';
    this.router.navigate([], { relativeTo: this.route, queryParams: { height: null, hash: null }, queryParamsHandling: 'merge' });
  }

  ngOnDestroy(): void { this.sub?.unsubscribe(); this.routeSub?.unsubscribe(); this.pollSub?.unsubscribe(); }
}
