// SPDX-License-Identifier: MPL-2.0
using System;
using System.Collections.Generic;
using Microsoft.Win32;

namespace Wayfinch.Setup
{
    internal sealed class ShellValue
    {
        internal readonly RegistryValueKind Kind;
        internal readonly object Data; // string, string[], byte[], int or long

        internal ShellValue(RegistryValueKind kind, object data)
        {
            Kind = kind;
            Data = data;
        }

        internal static ShellValue Text(string value)
        {
            return new ShellValue(RegistryValueKind.String, value);
        }

        internal static ShellValue Number(int value)
        {
            return new ShellValue(RegistryValueKind.DWord, value);
        }

        internal static ShellValue List(string[] value)
        {
            return new ShellValue(RegistryValueKind.MultiString, value);
        }

        internal static bool Same(ShellValue a, ShellValue b)
        {
            if (a == null || b == null) return a == null && b == null;
            if (a.Kind != b.Kind) return false;
            Array left = a.Data as Array, right = b.Data as Array;
            if (left == null || right == null) return Equals(a.Data, b.Data);
            if (left.Length != right.Length) return false;
            for (int i = 0; i < left.Length; ++i)
                if (!Equals(left.GetValue(i), right.GetValue(i))) return false;
            return true;
        }
    }

    // Paths are relative to the user's hive. The empty value name is the default value.
    internal interface IShellStore
    {
        bool Exists(string path);
        string[] Keys(string path);
        string[] Names(string path);
        ShellValue Read(string path, string name);
        void Create(string path);
        void Write(string path, string name, ShellValue value);
        void Delete(string path, string name);
        // Leaves the key in place if it has any value or subkey.
        void DeleteEmptyKey(string path);
    }

    internal sealed class RegistryShellStore : IShellStore
    {
        private readonly RegistryKey root;

        // Tests pass the root of a private hive loaded from a scratch file.
        internal RegistryShellStore(RegistryKey root)
        {
            if (root == null) throw new ArgumentNullException("root");
            this.root = root;
        }

        internal static RegistryShellStore CurrentUser()
        {
            return new RegistryShellStore(RegistryKey.OpenBaseKey(RegistryHive.CurrentUser, RegistryView.Registry64));
        }

        public bool Exists(string path)
        {
            using (RegistryKey key = root.OpenSubKey(path)) return key != null;
        }

        public string[] Keys(string path)
        {
            using (RegistryKey key = root.OpenSubKey(path))
                return key == null ? new string[0] : key.GetSubKeyNames();
        }

        public string[] Names(string path)
        {
            using (RegistryKey key = root.OpenSubKey(path))
                return key == null ? new string[0] : key.GetValueNames();
        }

        public ShellValue Read(string path, string name)
        {
            using (RegistryKey key = root.OpenSubKey(path))
            {
                if (key == null) return null;
                object data = key.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
                return data == null ? null : new ShellValue(key.GetValueKind(name), data);
            }
        }

        public void Create(string path)
        {
            using (RegistryKey key = root.CreateSubKey(path))
                if (key == null) throw new InvalidOperationException("Windows could not create a registry key.");
        }

        public void Write(string path, string name, ShellValue value)
        {
            using (RegistryKey key = root.CreateSubKey(path))
            {
                if (key == null) throw new InvalidOperationException("Windows could not create a registry key.");
                key.SetValue(name, value.Data, value.Kind);
            }
        }

        public void Delete(string path, string name)
        {
            using (RegistryKey key = root.OpenSubKey(path, true))
                if (key != null) key.DeleteValue(name, false);
        }

        public void DeleteEmptyKey(string path)
        {
            using (RegistryKey key = root.OpenSubKey(path))
                if (key == null || key.ValueCount != 0 || key.SubKeyCount != 0) return;
            root.DeleteSubKey(path, false); // Throws if a subkey has appeared.
        }
    }

    // Undoes this call's own changes, newest first. A value or file that someone
    // else has changed in the meantime is left alone and reported.
    internal sealed class ShellJournal
    {
        private readonly IShellStore store;
        private readonly Stack<Action> undo = new Stack<Action>();

        internal ShellJournal(IShellStore store) { this.store = store; }

        internal void OnUndo(Action action) { undo.Push(action); }

        internal void Write(string path, string name, ShellValue value)
        {
            ShellValue before = store.Read(path, name);
            if (ShellValue.Same(before, value)) return;
            List<string> added = new List<string>(); // Children first.
            for (string key = path; key != null && !store.Exists(key); key = Parent(key)) added.Add(key);
            undo.Push(delegate
            {
                RestoreValue(path, name, value, before);
                foreach (string key in added) store.DeleteEmptyKey(key);
            });
            store.Write(path, name, value);
        }

        internal void Delete(string path, string name)
        {
            ShellValue before = store.Read(path, name);
            if (before == null) return;
            undo.Push(delegate { RestoreValue(path, name, null, before); });
            store.Delete(path, name);
        }

        internal void DeleteEmptyKey(string path)
        {
            if (!store.Exists(path)) return;
            undo.Push(delegate { if (!store.Exists(path)) store.Create(path); });
            store.DeleteEmptyKey(path);
        }

        private void RestoreValue(string path, string name, ShellValue written, ShellValue before)
        {
            ShellValue now = store.Read(path, name);
            if (ShellValue.Same(now, before)) return;
            if (!ShellValue.Same(now, written))
                throw new InvalidOperationException("Another program changed a registry value during setup.");
            if (before == null) store.Delete(path, name);
            else store.Write(path, name, before);
        }

        // Tries every step, even after a failure.
        internal List<Exception> Rollback()
        {
            List<Exception> errors = new List<Exception>();
            while (undo.Count != 0)
            {
                try { undo.Pop()(); }
                catch (Exception error) { errors.Add(error); }
            }
            return errors;
        }

        internal static string Parent(string path)
        {
            int slash = path.LastIndexOf('\\');
            return slash < 0 ? null : path.Substring(0, slash);
        }
    }
}
