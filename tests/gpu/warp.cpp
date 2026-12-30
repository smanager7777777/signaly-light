// DirectML без видеокарты: те же вычисления на программной видеокарте Windows (WARP) — ищем, какая часть модели считается неверно.
// warp.exe <папка с onnxruntime.dll и DirectML.dll> <список.txt>
// Строка списка: имя | модель.onnx | opt 0…99 | слияние графа 0/1 | вход=файл.bin=1,4,2049,476;… | выход=эталон.bin;…
#include <windows.h>
#include <d3d12.h>
#include <dxgi1_4.h>
#include <DirectML.h>
#include <cstdio>
#include <cmath>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>
#include <chrono>
#include "onnxruntime_c_api.h"
#include "dml_provider_factory.h"
#pragma comment(lib, "d3d12.lib")
#pragma comment(lib, "dxgi.lib")
using namespace std;
static const OrtApi* A;
struct Bad { string s; };
static void ok(OrtStatus* s) { if (s) { string m = A->GetErrorMessage(s); A->ReleaseStatus(s); throw Bad{m}; } }
static void hr(HRESULT h, const char* w) { if (FAILED(h)) { char b[200]; sprintf_s(b, "%s 0x%08lX", w, (unsigned long)h); throw Bad{b}; } }
static vector<string> cut(const string& s, char c) { vector<string> r; string x; stringstream q(s); while (getline(q, x, c)) r.push_back(x); return r; }
static vector<float> load(const string& f) { ifstream i(f, ios::binary | ios::ate); if (!i) throw Bad{"нет файла " + f}; size_t n = (size_t)i.tellg(); vector<float> v(n / 4); i.seekg(0); i.read((char*)v.data(), n); return v; }
int main(int c, char** v) {
  SetConsoleOutputCP(65001); setvbuf(stdout, nullptr, _IONBF, 0); string d = v[1]; SetDllDirectoryA(d.c_str());
  HMODULE dml = LoadLibraryA((d + "\\DirectML.dll").c_str()), l = LoadLibraryExA((d + "\\onnxruntime.dll").c_str(), nullptr, LOAD_WITH_ALTERED_SEARCH_PATH); if (!l || !dml) { printf("библиотеки не открылись %lu\n", GetLastError()); return 1; }
  A = ((const OrtApiBase * (*)()) GetProcAddress(l, "OrtGetApiBase"))()->GetApi(ORT_API_VERSION); auto mk = (decltype(&DMLCreateDevice1))GetProcAddress(dml, "DMLCreateDevice1");
  OrtEnv* env; ok(A->CreateEnv(ORT_LOGGING_LEVEL_ERROR, "w", &env)); const OrtDmlApi* D; ok(A->GetExecutionProviderApi("DML", ORT_API_VERSION, (const void**)&D)); OrtMemoryInfo* mi; ok(A->CreateCpuMemoryInfo(OrtArenaAllocator, OrtMemTypeDefault, &mi));
  IDXGIFactory4* fa; CreateDXGIFactory1(IID_PPV_ARGS(&fa)); IDXGIAdapter1* ad; for (UINT i = 0; fa->EnumAdapters1(i, &ad) == S_OK; i++) { DXGI_ADAPTER_DESC1 q; ad->GetDesc1(&q); printf("видеокарта %u: %ls %04X:%04X flags %u\n", i, q.Description, q.VendorId, q.DeviceId, q.Flags); }
  fa->EnumWarpAdapter(IID_PPV_ARGS(&ad)); ifstream f(v[2]); string s;
  while (getline(f, s)) {
    auto p = cut(s, '|'); if (p.size() < 6) continue; printf("%-34s ", p[0].c_str());
    try {
      ID3D12Device* dev; hr(D3D12CreateDevice(ad, D3D_FEATURE_LEVEL_11_0, IID_PPV_ARGS(&dev)), "d3d12"); D3D12_COMMAND_QUEUE_DESC qd = {}; qd.Type = D3D12_COMMAND_LIST_TYPE_COMPUTE; qd.Flags = D3D12_COMMAND_QUEUE_FLAG_DISABLE_GPU_TIMEOUT; ID3D12CommandQueue* cq; hr(dev->CreateCommandQueue(&qd, IID_PPV_ARGS(&cq)), "queue"); IDMLDevice* dd; hr(mk(dev, DML_CREATE_DEVICE_FLAG_NONE, DML_FEATURE_LEVEL_5_0, IID_PPV_ARGS(&dd)), "dml");
      OrtSessionOptions* o; ok(A->CreateSessionOptions(&o)); ok(A->DisableMemPattern(o)); ok(A->SetSessionExecutionMode(o, ORT_SEQUENTIAL)); ok(A->SetSessionGraphOptimizationLevel(o, (GraphOptimizationLevel)atoi(p[2].c_str()))); if (p[3] == "0") ok(A->AddSessionConfigEntry(o, "ep.dml.disable_graph_fusion", "1"));
      ok(D->SessionOptionsAppendExecutionProvider_DML1(o, dd, cq)); wstring w(p[1].begin(), p[1].end()); OrtSession* se; auto t0 = chrono::steady_clock::now(); ok(A->CreateSession(env, w.c_str(), o, &se)); auto ms = [&] { auto t = chrono::steady_clock::now(); auto r = chrono::duration_cast<chrono::milliseconds>(t - t0).count(); t0 = t; return (long long)r; }; printf("открыть %lld мс, ", ms());
      vector<vector<float>> data; vector<string> in, on; vector<OrtValue*> iv, ov; vector<const char*> ic, oc; vector<string> ref; auto li = cut(p[4], ';'), lo = cut(p[5], ';'); data.reserve(li.size());
      for (auto& x : li) { auto z = cut(x, '='); in.push_back(z[0]); data.push_back(load(z[1])); vector<int64_t> dm; for (auto& k : cut(z[2], ',')) dm.push_back(stoll(k)); OrtValue* q; ok(A->CreateTensorWithDataAsOrtValue(mi, data.back().data(), data.back().size() * 4, dm.data(), dm.size(), ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &q)); iv.push_back(q); }
      for (auto& x : lo) { auto z = cut(x, '='); on.push_back(z[0]); ref.push_back(z[1]); ov.push_back(nullptr); } for (auto& x : in) ic.push_back(x.c_str()); for (auto& x : on) oc.push_back(x.c_str());
      ms(); ok(A->Run(se, nullptr, ic.data(), iv.data(), iv.size(), oc.data(), oc.size(), ov.data())); printf("счёт %lld мс;", ms());
      for (size_t i = 0; i < ov.size(); i++) { float* y; ok(A->GetTensorMutableData(ov[i], (void**)&y)); auto r = load(ref[i]); double e = 0, m = 1e-9; size_t nan = 0; for (size_t k = 0; k < r.size(); k++) { if (!isfinite(y[k])) { nan++; continue; } e += fabs(y[k] - r[k]); m += fabs(r[k]); } printf(" %s %.4f %%%s", on[i].c_str(), 100 * e / m, nan ? " НЕ ЧИСЛА" : ""); A->ReleaseValue(ov[i]); }
      printf("\n"); for (auto x : iv) A->ReleaseValue(x); A->ReleaseSession(se); A->ReleaseSessionOptions(o); dd->Release(); cq->Release(); dev->Release();
    } catch (Bad& e) { printf(" ОШИБКА %s\n", e.s.substr(0, 400).c_str()); }
  }
  return 0;
}
