// SPDX-License-Identifier: MPL-2.0
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Win32;

namespace Wayfinch.Setup
{
    // Saffron from brand/Colors.json, mixed the same way as windows/ui/modules.css.
    internal sealed class SetupTheme
    {
        internal bool Dark;
        internal bool Contrast;
        internal Color Paper, Band, Ink, Muted, Edge, Field;
        internal Color Primary, PrimaryText, Danger, DangerText, Focus;

        internal static SetupTheme Saffron(bool dark)
        {
            SetupTheme theme = new SetupTheme();
            Color tint = dark ? Color.FromArgb(0x28, 0x24, 0x20) : Color.FromArgb(0xFF, 0xF6, 0xDD);
            theme.Dark = dark;
            theme.Ink = dark ? Color.FromArgb(0xFF, 0xFD, 0xF4) : Color.FromArgb(0x25, 0x23, 0x27);
            theme.Paper = dark ? Mix(tint, Color.Black, .82) : Mix(tint, Color.White, .30);
            theme.Primary = dark ? Color.FromArgb(0xF5, 0xB9, 0x18) : Color.FromArgb(0xF8, 0xB7, 0x13);
            theme.PrimaryText = Color.FromArgb(0x1C, 0x1A, 0x1E);
            theme.Band = dark ? Mix(theme.Primary, theme.Paper, .14) : tint;
            theme.Muted = Mix(theme.Ink, theme.Paper, .76);
            theme.Edge = Mix(theme.Ink, theme.Paper, .16);
            theme.Field = Mix(theme.Ink, theme.Paper, .58);
            theme.Danger = dark ? Color.FromArgb(0xFF, 0x6B, 0x3F) : Color.FromArgb(0xC4, 0x32, 0x0F);
            theme.DangerText = dark ? theme.PrimaryText : Color.White;
            theme.Focus = theme.Ink;
            return theme;
        }

        internal static SetupTheme HighContrast()
        {
            return HighContrast(SystemColors.Window, SystemColors.WindowText,
                SystemColors.Highlight, SystemColors.HighlightText);
        }

        internal static SetupTheme HighContrast(Color back, Color text, Color highlight, Color highlightText)
        {
            SetupTheme theme = new SetupTheme();
            theme.Contrast = true;
            theme.Dark = back.GetBrightness() < .5f;
            theme.Paper = theme.Band = back;
            theme.Ink = theme.Muted = theme.Edge = theme.Field = theme.Focus = text;
            theme.Primary = theme.Danger = highlight;
            theme.PrimaryText = theme.DangerText = highlightText;
            return theme;
        }

        internal static SetupTheme FromSystem()
        {
            if (SystemInformation.HighContrast) return HighContrast();
            return Saffron(ReadNumber(
                @"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1) == 0);
        }

        internal static float SystemTextScale()
        {
            int percent = ReadNumber(@"Software\Microsoft\Accessibility", "TextScaleFactor", 100);
            return Math.Max(100, Math.Min(225, percent)) / 100f;
        }

        internal static Color Mix(Color top, Color under, double amount)
        {
            return Color.FromArgb(
                (int)Math.Round(top.R * amount + under.R * (1 - amount)),
                (int)Math.Round(top.G * amount + under.G * (1 - amount)),
                (int)Math.Round(top.B * amount + under.B * (1 - amount)));
        }

        private static int ReadNumber(string key, string name, int fallback)
        {
            try
            {
                using (RegistryKey opened = Registry.CurrentUser.OpenSubKey(key, false))
                {
                    object value = opened == null ? null : opened.GetValue(name);
                    return value is int ? (int)value : fallback;
                }
            }
            catch (Exception error)
            {
                if (error is System.Security.SecurityException || error is UnauthorizedAccessException ||
                    error is System.IO.IOException) return fallback;
                throw;
            }
        }
    }

    // Colors, scale and fonts for one build of the page.
    internal sealed class SetupLook : IDisposable
    {
        internal readonly SetupTheme Theme;
        internal readonly float Scale;
        internal readonly float TextScale;
        internal readonly Font Title, Strong, Body, Small;

        internal SetupLook(SetupTheme theme, float scale, float textScale)
        {
            Theme = theme;
            Scale = scale;
            TextScale = textScale;
            Title = MakeFont("Segoe UI Semibold", 27);
            Strong = MakeFont("Segoe UI Semibold", 15);
            Body = MakeFont("Segoe UI", 15);
            Small = MakeFont("Segoe UI", 13);
        }

        private Font MakeFont(string family, float pixels)
        {
            return new Font(family, pixels * Scale * TextScale, FontStyle.Regular, GraphicsUnit.Pixel);
        }

        internal int Px(double value) { return (int)Math.Round(value * Scale); }

        internal static int TextHeight(string text, Font font, int width)
        {
            if (String.IsNullOrEmpty(text)) return 0;
            return TextRenderer.MeasureText(text, font, new Size(Math.Max(1, width), Int32.MaxValue),
                SetupText.Wrapped).Height;
        }

        internal static GraphicsPath Rounded(RectangleF box, float radius)
        {
            GraphicsPath path = new GraphicsPath();
            float d = Math.Max(1, Math.Min(radius * 2, Math.Min(box.Width, box.Height)));
            path.AddArc(box.Left, box.Top, d, d, 180, 90);
            path.AddArc(box.Right - d, box.Top, d, d, 270, 90);
            path.AddArc(box.Right - d, box.Bottom - d, d, d, 0, 90);
            path.AddArc(box.Left, box.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        public void Dispose()
        {
            Title.Dispose();
            Strong.Dispose();
            Body.Dispose();
            Small.Dispose();
        }
    }

    // A label measured and painted with the same flags, so wrapped text never clips.
    internal sealed class SetupText : Label
    {
        internal const TextFormatFlags Wrapped = TextFormatFlags.WordBreak | TextFormatFlags.TextBoxControl |
            TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix;

        internal SetupText(string text, Font font, Color color)
        {
            Text = text;
            Font = font;
            ForeColor = color;
            BackColor = Color.Transparent;
            UseMnemonic = false;
            AutoSize = false;
            AccessibleRole = AccessibleRole.StaticText;
        }

        public override Size GetPreferredSize(Size proposed)
        {
            return new Size(proposed.Width, SetupLook.TextHeight(Text, Font, proposed.Width));
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            TextRenderer.DrawText(e.Graphics, Text, Font, ClientRectangle, ForeColor, Wrapped);
        }
    }

    internal enum SetupButtonKind { Primary, Secondary, Danger }

    internal sealed class SetupButton : Button
    {
        private readonly SetupLook look;
        private readonly SetupButtonKind kind;
        private bool over, down;

        internal SetupButton(string text, SetupButtonKind kind, SetupLook look, Action click)
        {
            this.look = look;
            this.kind = kind;
            Text = text;
            Font = look.Strong;
            UseMnemonic = true;
            BackColor = look.Theme.Paper;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            Click += delegate { click(); };
        }

        internal bool Destructive { get { return kind == SetupButtonKind.Danger; } }

        public override Size GetPreferredSize(Size proposed)
        {
            Size text = TextRenderer.MeasureText(Text, Font, Size.Empty, TextFormatFlags.SingleLine);
            return new Size(Math.Max(look.Px(92), text.Width + look.Px(30)),
                Math.Max(look.Px(42), text.Height + look.Px(16)));
        }

        protected override void OnMouseEnter(EventArgs e) { over = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { over = down = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e) { down = true; Invalidate(); base.OnMouseDown(e); }
        protected override void OnMouseUp(MouseEventArgs e) { down = false; Invalidate(); base.OnMouseUp(e); }
        protected override void OnGotFocus(EventArgs e) { base.OnGotFocus(e); Invalidate(); }
        protected override void OnLostFocus(EventArgs e) { base.OnLostFocus(e); Invalidate(); }

        protected override void OnPaint(PaintEventArgs e)
        {
            SetupTheme theme = look.Theme;
            Graphics g = e.Graphics;
            g.Clear(BackColor);
            g.SmoothingMode = SmoothingMode.AntiAlias;

            bool filled = Enabled && kind != SetupButtonKind.Secondary;
            Color fill = !filled ? theme.Paper :
                kind == SetupButtonKind.Primary ? theme.Primary : theme.Danger;
            Color text = !filled ? theme.Ink :
                kind == SetupButtonKind.Primary ? theme.PrimaryText : theme.DangerText;
            if (theme.Contrast)
            {
                if (over && !filled) { fill = theme.Primary; text = theme.PrimaryText; }
            }
            else if (over || down)
            {
                fill = SetupTheme.Mix(filled ? text : theme.Ink, fill, down ? .16 : .08);
            }
            if (!Enabled && !theme.Contrast) text = theme.Muted;

            float inset = look.Px(3) + .5f;
            RectangleF box = new RectangleF(inset, inset, Width - 2 * inset - 1, Height - 2 * inset - 1);
            using (GraphicsPath path = SetupLook.Rounded(box, look.Px(8)))
            using (SolidBrush brush = new SolidBrush(fill))
            using (Pen pen = new Pen(filled && !theme.Contrast ? fill : theme.Field, Math.Max(1, look.Px(1))))
            {
                // Contrast themes have no spare color, so a dashed edge marks a disabled button.
                if (!Enabled) pen.DashStyle = DashStyle.Dash;
                g.FillPath(brush, path);
                g.DrawPath(pen, path);
            }
            if (Focused && (ShowFocusCues || theme.Contrast))
            {
                float width = Math.Max(2, look.Px(2));
                RectangleF ring = new RectangleF(width / 2, width / 2, Width - width - 1, Height - width - 1);
                using (GraphicsPath path = SetupLook.Rounded(ring, look.Px(10)))
                using (Pen pen = new Pen(theme.Focus, width)) g.DrawPath(pen, path);
            }
            TextFormatFlags flags = TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter |
                TextFormatFlags.SingleLine;
            if (!ShowKeyboardCues) flags |= TextFormatFlags.HidePrefix;
            TextRenderer.DrawText(g, Text, Font, ClientRectangle, text, flags);
        }
    }

    // One checkbox with its explanation inside the same target.
    internal sealed class SetupCheck : CheckBox
    {
        private readonly SetupLook look;
        private readonly string note;

        internal SetupCheck(string text, string note, bool value, SetupLook look, Action<bool> changed)
        {
            this.look = look;
            this.note = note;
            Text = text;
            Font = look.Strong;
            Checked = value;
            AccessibleDescription = note;
            BackColor = look.Theme.Paper;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            CheckedChanged += delegate { changed(Checked); };
        }

        private int Box { get { return look.Px(20); } }
        private int TextLeft { get { return look.Px(3) + Box + look.Px(12); } }
        private int TitleHeight { get { return TextRenderer.MeasureText("Ag", Font, Size.Empty, TextFormatFlags.NoPadding).Height; } }

        // Text here may wrap at large text sizes, so measure without the mnemonic marker.
        private int TitleBlock(int width)
        {
            return SetupLook.TextHeight(Text.Replace("&", ""), Font, width - TextLeft - look.Px(4));
        }

        public override Size GetPreferredSize(Size proposed)
        {
            int height = TitleBlock(proposed.Width) +
                SetupLook.TextHeight(note, look.Small, proposed.Width - TextLeft - look.Px(4));
            return new Size(proposed.Width, Math.Max(height, Box) + look.Px(10));
        }

        protected override void OnGotFocus(EventArgs e) { base.OnGotFocus(e); Invalidate(); }
        protected override void OnLostFocus(EventArgs e) { base.OnLostFocus(e); Invalidate(); }

        protected override void OnPaint(PaintEventArgs e)
        {
            SetupTheme theme = look.Theme;
            Graphics g = e.Graphics;
            g.Clear(BackColor);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            int top = look.Px(5);
            float boxTop = top + Math.Max(0, (TitleHeight - Box) / 2f);
            RectangleF box = new RectangleF(look.Px(3) + .5f, boxTop + .5f, Box - 1, Box - 1);
            using (GraphicsPath path = SetupLook.Rounded(box, look.Px(5)))
            {
                using (SolidBrush brush = new SolidBrush(Checked ? theme.Primary : theme.Paper)) g.FillPath(brush, path);
                using (Pen pen = new Pen(Checked && !theme.Contrast ? theme.Ink : theme.Field, Math.Max(1.25f, 1.25f * look.Scale)))
                    g.DrawPath(pen, path);
            }
            if (Checked)
            {
                using (Pen pen = new Pen(theme.PrimaryText, 2.2f * look.Scale))
                {
                    pen.StartCap = pen.EndCap = LineCap.Round;
                    pen.LineJoin = LineJoin.Round;
                    g.DrawLines(pen, new[] {
                        new PointF(box.Left + box.Width * .25f, box.Top + box.Height * .53f),
                        new PointF(box.Left + box.Width * .43f, box.Top + box.Height * .71f),
                        new PointF(box.Left + box.Width * .76f, box.Top + box.Height * .31f) });
                }
            }

            int width = Width - TextLeft - look.Px(4);
            int titleHeight = TitleBlock(Width);
            TextFormatFlags flags = TextFormatFlags.WordBreak | TextFormatFlags.TextBoxControl | TextFormatFlags.NoPadding;
            if (!ShowKeyboardCues) flags |= TextFormatFlags.HidePrefix;
            TextRenderer.DrawText(g, Text, Font, new Rectangle(TextLeft, top, width, titleHeight), theme.Ink, flags);
            TextRenderer.DrawText(g, note, look.Small,
                new Rectangle(TextLeft, top + titleHeight, width, Height - top - titleHeight), theme.Muted, SetupText.Wrapped);

            if (Focused && (ShowFocusCues || theme.Contrast))
            {
                float line = Math.Max(2, look.Px(2));
                RectangleF ring = new RectangleF(line / 2, line / 2, Width - line - 1, Height - line - 1);
                using (GraphicsPath path = SetupLook.Rounded(ring, look.Px(8)))
                using (Pen pen = new Pen(theme.Focus, line)) g.DrawPath(pen, path);
            }
        }
    }

    // A titled explanation, optionally with one action on the right.
    internal sealed class SetupRow : Panel
    {
        private readonly SetupLook look;
        private readonly SetupText title, note;
        private readonly SetupButton button;
        private readonly bool boxed;

        internal SetupRow(string heading, string text, SetupButton button, bool boxed, SetupLook look)
        {
            this.look = look;
            this.button = button;
            this.boxed = boxed;
            BackColor = look.Theme.Paper;
            SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint |
                ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            title = new SetupText(heading, look.Strong, look.Theme.Ink);
            note = new SetupText(text, look.Small, look.Theme.Muted);
            title.BackColor = note.BackColor = boxed ? look.Theme.Band : look.Theme.Paper;
            Controls.Add(title);
            Controls.Add(note);
            if (button != null)
            {
                button.AccessibleDescription = heading + ". " + text;
                Controls.Add(button);
            }
        }

        private int Arrange(int width, bool apply)
        {
            int side = boxed ? look.Px(16) : 0;
            int pad = boxed ? look.Px(12) : look.Px(13);
            Size action = button == null ? Size.Empty : button.GetPreferredSize(Size.Empty);
            int beside = width - 2 * side - (button == null ? 0 : action.Width + look.Px(20));
            bool below = button != null && beside < look.Px(230) * look.TextScale;
            int textWidth = below ? width - 2 * side : beside;
            int titleHeight = title.GetPreferredSize(new Size(textWidth, 0)).Height;
            int noteHeight = note.GetPreferredSize(new Size(textWidth, 0)).Height;
            int text = titleHeight + look.Px(2) + noteHeight;
            int inner = button == null ? text : below ? text + look.Px(8) + action.Height : Math.Max(text, action.Height);
            if (apply)
            {
                int top = pad + (below ? 0 : (inner - text) / 2);
                title.SetBounds(side, top, textWidth, titleHeight);
                note.SetBounds(side, top + titleHeight + look.Px(2), textWidth, noteHeight);
                if (button != null)
                    button.SetBounds(below ? side : width - side - action.Width,
                        below ? pad + inner - action.Height : pad + (inner - action.Height) / 2, action.Width, action.Height);
            }
            return inner + 2 * pad;
        }

        public override Size GetPreferredSize(Size proposed)
        {
            return new Size(proposed.Width, Arrange(proposed.Width, false));
        }

        protected override void OnLayout(LayoutEventArgs e) { Arrange(Width, true); }

        // A line only separates two plain rows.
        private bool DividedFromAbove()
        {
            int index = Parent == null ? 0 : Parent.Controls.GetChildIndex(this);
            SetupRow above = index > 0 ? Parent.Controls[index - 1] as SetupRow : null;
            return above != null && !above.boxed;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.Clear(look.Theme.Paper);
            if (boxed)
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                using (GraphicsPath path = SetupLook.Rounded(new RectangleF(.5f, .5f, Width - 2, Height - 2), look.Px(10)))
                using (SolidBrush brush = new SolidBrush(look.Theme.Band))
                using (Pen pen = new Pen(look.Theme.Edge, Math.Max(1, look.Px(1))))
                {
                    g.FillPath(brush, path);
                    g.DrawPath(pen, path);
                }
            }
            else if (DividedFromAbove())
            {
                using (SolidBrush brush = new SolidBrush(look.Theme.Edge))
                    g.FillRectangle(brush, 0, 0, Width, Math.Max(1, look.Px(1)));
            }
        }
    }

    internal sealed class SetupProgress : Control
    {
        private readonly SetupLook look;
        private int value;

        internal SetupProgress(SetupLook look)
        {
            this.look = look;
            TabStop = true;
            BackColor = look.Theme.Paper;
            AccessibleRole = AccessibleRole.ProgressBar;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.Selectable |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        }

        internal int Value
        {
            get { return value; }
            set
            {
                int next = Math.Max(0, Math.Min(100, value));
                if (next == this.value) return;
                this.value = next;
                Invalidate();
                if (IsHandleCreated) AccessibilityNotifyClients(AccessibleEvents.ValueChange, -1);
            }
        }

        public override Size GetPreferredSize(Size proposed) { return new Size(proposed.Width, look.Px(16)); }
        protected override AccessibleObject CreateAccessibilityInstance() { return new Accessible(this); }
        protected override void OnGotFocus(EventArgs e) { base.OnGotFocus(e); Invalidate(); }
        protected override void OnLostFocus(EventArgs e) { base.OnLostFocus(e); Invalidate(); }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.Clear(BackColor);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            float inset = look.Px(2) + .5f;
            RectangleF box = new RectangleF(inset, inset, Width - 2 * inset - 1, Height - 2 * inset - 1);
            using (GraphicsPath track = SetupLook.Rounded(box, box.Height / 2))
            using (SolidBrush empty = new SolidBrush(look.Theme.Contrast ? look.Theme.Paper : look.Theme.Edge))
            using (SolidBrush full = new SolidBrush(look.Theme.Primary))
            using (Pen pen = new Pen(look.Theme.Field, Focused && look.Theme.Contrast ? look.Px(2) : 1))
            {
                g.FillPath(empty, track);
                Region old = g.Clip;
                g.SetClip(track, CombineMode.Intersect);
                g.FillRectangle(full, box.Left, box.Top, box.Width * value / 100f, box.Height + 1);
                g.Clip = old;
                g.DrawPath(pen, track);
            }
        }

        private sealed class Accessible : ControlAccessibleObject
        {
            private readonly SetupProgress owner;
            internal Accessible(SetupProgress owner) : base(owner) { this.owner = owner; }
            public override string Value { get { return owner.value + "%"; } set { } }
        }
    }

    // Stacks its children vertically and scrolls when they do not fit.
    internal sealed class SetupStack : Panel
    {
        private readonly SetupLook look;
        private readonly Dictionary<Control, int> gaps = new Dictionary<Control, int>();

        internal SetupStack(SetupLook look)
        {
            this.look = look;
            AutoScroll = true;
            TabStop = false;
            BackColor = look.Theme.Paper;
            DoubleBuffered = true;
        }

        internal T Put<T>(T control, int gap) where T : Control
        {
            gaps[control] = look.Px(gap);
            Controls.Add(control);
            return control;
        }

        internal void ScrollBy(int amount)
        {
            Point at = AutoScrollPosition;
            AutoScrollPosition = new Point(0, Math.Max(0, -at.Y + amount));
        }

        internal int ContentHeight(int width, bool apply)
        {
            int side = look.Px(32), y = look.Px(12), inner = Math.Max(1, width - 2 * side);
            foreach (Control control in Controls)
            {
                y += gaps[control];
                int height = control.GetPreferredSize(new Size(inner, 0)).Height;
                if (apply) control.SetBounds(side, y + AutoScrollPosition.Y, inner, height);
                y += height;
            }
            return y + look.Px(16);
        }

        protected override void OnLayout(LayoutEventArgs e)
        {
            // Decide on the scroll bar here. ClientSize still reflects the previous layout.
            int width = ContentHeight(Width, false) <= Height ? Width : Width - SystemInformation.VerticalScrollBarWidth;
            int height = ContentHeight(width, true);
            Size wanted = new Size(0, height);
            if (AutoScrollMinSize != wanted) AutoScrollMinSize = wanted;
            base.OnLayout(e);
        }
    }

    internal sealed class SetupHeader : Control
    {
        private readonly SetupLook look;
        private readonly Image mark;
        private readonly SetupText title, note;

        internal SetupHeader(string heading, string text, Image mark, SetupLook look)
        {
            this.look = look;
            this.mark = mark;
            BackColor = look.Theme.Band;
            TabStop = false;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.ResizeRedraw |
                ControlStyles.OptimizedDoubleBuffer, true);
            SetStyle(ControlStyles.Selectable, false);
            title = new SetupText(heading, look.Title, look.Theme.Ink);
            note = new SetupText(text, look.Body, look.Theme.Muted);
            title.BackColor = note.BackColor = BackColor;
            Controls.Add(title);
            Controls.Add(note);
        }

        private int Arrange(int width, bool apply)
        {
            int size = look.Px(76), left = look.Px(32) + size + look.Px(20), pad = look.Px(24);
            int inner = Math.Max(1, width - left - look.Px(28));
            int first = title.GetPreferredSize(new Size(inner, 0)).Height;
            int second = note.GetPreferredSize(new Size(inner, 0)).Height;
            int text = first + look.Px(3) + second;
            int content = Math.Max(size, text);
            if (apply)
            {
                int top = pad + (content - text) / 2;
                title.SetBounds(left, top, inner, first);
                note.SetBounds(left, top + first + look.Px(3), inner, second);
            }
            return content + 2 * pad;
        }

        public override Size GetPreferredSize(Size proposed)
        {
            return new Size(proposed.Width, Arrange(proposed.Width, false));
        }

        protected override void OnLayout(LayoutEventArgs e) { Arrange(Width, true); }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.Clear(BackColor);
            int size = look.Px(76);
            if (mark != null)
            {
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                Rectangle at = new Rectangle(look.Px(32), (Height - size) / 2, size, size);
                if (look.Theme.Dark)
                {
                    // The icon's charcoal head needs a light ground on dark themes.
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    using (GraphicsPath tile = SetupLook.Rounded(at, look.Px(18)))
                    using (SolidBrush cream = new SolidBrush(Color.FromArgb(0xFF, 0xF9, 0xE9))) g.FillPath(cream, tile);
                    at.Inflate(-look.Px(8), -look.Px(8));
                }
                g.DrawImage(mark, at);
            }
            if (look.Theme.Contrast)
                using (SolidBrush brush = new SolidBrush(look.Theme.Edge))
                    g.FillRectangle(brush, 0, Height - Math.Max(1, look.Px(1)), Width, Math.Max(1, look.Px(1)));
        }
    }

    internal sealed class SetupFooter : Panel
    {
        private readonly SetupLook look;
        private readonly SetupText note;
        private readonly SetupButton[] buttons;

        internal SetupFooter(string text, SetupButton[] buttons, SetupLook look)
        {
            this.look = look;
            this.buttons = buttons;
            BackColor = look.Theme.Paper;
            SetStyle(ControlStyles.ResizeRedraw, true);
            note = new SetupText(text, look.Small, look.Theme.Muted);
            note.BackColor = BackColor;
            Controls.Add(note);
            Controls.AddRange(buttons);
        }

        private int Arrange(int width, bool apply)
        {
            int side = look.Px(32), gap = look.Px(8), pad = look.Px(14);
            int inner = Math.Max(1, width - 2 * side);
            int total = 0, tallest = 0;
            foreach (SetupButton button in buttons)
            {
                Size size = button.GetPreferredSize(Size.Empty);
                total += size.Width + (total == 0 ? 0 : gap);
                tallest = Math.Max(tallest, size.Height);
            }
            int noteWidth = TextRenderer.MeasureText(note.Text, note.Font, Size.Empty,
                TextFormatFlags.SingleLine | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix).Width + look.Px(4);
            bool beside = noteWidth + total + 2 * gap <= inner;
            int noteHeight = note.GetPreferredSize(new Size(beside ? noteWidth : inner, 0)).Height;
            bool stacked = total > inner;
            int y = pad;
            if (!beside)
            {
                if (apply) note.SetBounds(side, y, inner, noteHeight);
                y += noteHeight + (buttons.Length == 0 ? 0 : gap);
            }
            else if (apply)
            {
                note.SetBounds(side, y + (Math.Max(tallest, noteHeight) - noteHeight) / 2, noteWidth, noteHeight);
            }
            int x = side + inner - total;
            for (int i = 0; i < buttons.Length; i++)
            {
                Size size = buttons[i].GetPreferredSize(Size.Empty);
                if (stacked)
                {
                    if (apply) buttons[i].SetBounds(side, y, inner, size.Height);
                    y += size.Height + (i == buttons.Length - 1 ? 0 : gap);
                }
                else
                {
                    if (apply) buttons[i].SetBounds(x, y, size.Width, size.Height);
                    x += size.Width + gap;
                }
            }
            if (!stacked) y += beside ? Math.Max(tallest, noteHeight) : tallest;
            return y + pad;
        }

        public override Size GetPreferredSize(Size proposed)
        {
            return new Size(proposed.Width, Arrange(proposed.Width, false));
        }

        protected override void OnLayout(LayoutEventArgs e) { Arrange(Width, true); }

        protected override void OnPaint(PaintEventArgs e)
        {
            using (SolidBrush brush = new SolidBrush(look.Theme.Edge))
                e.Graphics.FillRectangle(brush, 0, 0, Width, Math.Max(1, look.Px(1)));
        }
    }

    internal static class SetupNative
    {
        internal const int DpiChanged = 0x02E0;

        [StructLayout(LayoutKind.Sequential)]
        internal struct Rect { internal int Left, Top, Right, Bottom; }

        [DllImport("user32.dll")]
        private static extern uint GetDpiForWindow(IntPtr window);
        [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "PrivateExtractIconsW")]
        private static extern uint PrivateExtractIcons(string file, int index, int width, int height,
            [Out] IntPtr[] icons, [Out] uint[] ids, uint count, uint flags);
        [DllImport("user32.dll")]
        private static extern bool DestroyIcon(IntPtr icon);
        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);
        [DllImport("uxtheme.dll", CharSet = CharSet.Unicode)]
        private static extern int SetWindowTheme(IntPtr window, string app, string ids);

        internal static float ScaleOf(Control control)
        {
            try
            {
                uint dpi = GetDpiForWindow(control.Handle);
                if (dpi > 0) return dpi / 96f;
            }
            catch (EntryPointNotFoundException) { }
            using (Graphics g = control.CreateGraphics()) return g.DpiX / 96f;
        }

        internal static void DarkFrame(Form form, bool dark)
        {
            int value = dark ? 1 : 0;
            try { DwmSetWindowAttribute(form.Handle, 20, ref value, 4); }
            catch (DllNotFoundException) { }
        }

        internal static void DarkScroll(Control control, bool dark)
        {
            SetWindowTheme(control.Handle, dark ? "DarkMode_Explorer" : null, null);
        }

        // The large frame of the executable's own icon. ExtractAssociatedIcon only offers 32 pixels.
        internal static Bitmap Mark(string executable)
        {
            IntPtr[] icons = new IntPtr[1];
            uint count = PrivateExtractIcons(executable, 0, 256, 256, icons, new uint[1], 1, 0);
            if (count == 1 && icons[0] != IntPtr.Zero)
            {
                try
                {
                    using (Icon icon = Icon.FromHandle(icons[0])) return icon.ToBitmap();
                }
                finally { DestroyIcon(icons[0]); }
            }
            using (Icon icon = Icon.ExtractAssociatedIcon(executable)) return icon == null ? null : icon.ToBitmap();
        }
    }
}
